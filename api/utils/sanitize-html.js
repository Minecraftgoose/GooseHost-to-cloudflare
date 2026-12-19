// ===== Markdown 渲染后的 HTML 白名单净化 =====
//
// marked 默认允许原始 HTML 透传。旧实现用 6 条正则黑名单删标签/属性，
// 可被 <svg/onload=...>、无引号 javascript:、自闭合 <iframe> 等写法绕过。
// 这里改成「重新构造」：扫描标签 token，只保留白名单标签与白名单属性，
// 属性值统一规范化输出，未知标签整体转义为文本。输出完全由本模块生成，
// 不再依赖"能否匹配到恶意写法"。

const ALLOWED_TAGS = new Set([
  'p', 'br', 'hr', 'div', 'span', 'blockquote', 'pre', 'code',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'em', 'strong', 'b', 'i', 'u', 's', 'del', 'ins', 'mark', 'sub', 'sup', 'small',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
  'a', 'img', 'figure', 'figcaption', 'details', 'summary', 'kbd', 'samp', 'var',
]);

const VOID_TAGS = new Set(['br', 'hr', 'img', 'col', 'wbr']);

// 属性白名单：不在其中的一律丢弃，因此任何 on* 事件属性都不可能出现在输出里。
const ALLOWED_ATTRS = new Set([
  'href', 'src', 'alt', 'title', 'class', 'id', 'width', 'height',
  'align', 'colspan', 'rowspan', 'start', 'type', 'aria-label', 'role', 'loading',
]);

const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'poster', 'background']);

function escapeText(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** 只允许安全协议与相对 URL；挡 javascript: / vbscript: / 实体混淆 / data:text/html。 */
function safeUrl(raw) {
  let v = String(raw || '').trim();
  // 先解常见 HTML 实体，避免 java&#x73;cript: 这类混淆
  v = v.replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (_, code) => {
    const n = /^x/i.test(code) ? parseInt(code.slice(1), 16) : parseInt(code, 10);
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });
  // 去掉控制字符与空白（javascript : 之类）
  const probe = v.replace(/[\u0000-\u0020\u007f]/g, '').toLowerCase();
  if (/^(javascript|vbscript|livescript|mocha|data):/.test(probe)) return null;
  if (probe.startsWith('//')) return null; // 协议相对外链不需要
  // 有显式协议时只放行 http(s) / mailto；无协议的相对路径与锚点放行
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) {
    return /^(https?:|mailto:)/i.test(v) ? v : null;
  }
  return v;
}

/** 解析一个标签 token 的属性，返回 [[name, value]]（属性名已小写、值已解实体）。 */
function parseAttrs(inner) {
  const out = [];
  // 支持 name="v" / name='v' / name=v （含 / 作为分隔符的情况由调用方先清理）
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(inner)) !== null) {
    const name = m[1].toLowerCase();
    let val = m[2] ?? m[3] ?? m[4] ?? '';
    val = val.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    if (name) out.push([name, val]);
  }
  return out;
}

/**
 * 把 marked.parse() 的输出净化成可安全插入页面的 HTML 片段。
 * 未知标签转义为文本，已知标签按白名单属性重建，URL 属性单独校验协议。
 */
export function sanitizeMdHtml(html) {
  const src = String(html ?? '');
  let out = '';
  let last = 0;
  const stack = [];   // 已输出的开标签：保证闭合标签不会提前闭合页面容器
  const tagRe = /<!--[\s\S]*?-->|<![^>]*>|<\?[^>]*\?>|<\/?([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>/g;

  let m;
  while ((m = tagRe.exec(src)) !== null) {
    out += src.slice(last, m.index); // 标签之外的文本原样保留（marked 已转义过正文里的 < >）
    last = m.index + m[0].length;

    const whole = m[0];
    // 注释 / 声明 / 处理指令一律丢弃
    if (!m[1]) continue;

    const rawName = m[1].toLowerCase();
    const closing = whole.startsWith('</');
    const selfClose = /\/\s*>$/.test(whole);

    if (!ALLOWED_TAGS.has(rawName)) {
      // 未知标签：转义成文本，内容仍可见但不可能被解析为元素
      out += escapeText(whole);
      continue;
    }

    if (closing) {
      // 只闭合栈里确实打开过的标签；不匹配的闭合标签直接丢弃，
      // 顺带按栈顺序补上被跨过的中间标签，保证输出结构完整。
      const idx = stack.lastIndexOf(rawName);
      if (idx === -1 || VOID_TAGS.has(rawName)) continue;
      for (let i = stack.length - 1; i > idx; i--) {
        out += `</${stack.pop()}>`;
      }
      out += `</${stack.pop()}>`;
      continue;
    }

    // 属性串里把结尾的 / 去掉；slashes 作为属性分隔符的情况由 parseAttrs 正则天然跳过
    let inner = m[2] || '';
    inner = inner.replace(/\/\s*$/, '');
    const attrs = [];
    for (const [name, value] of parseAttrs(inner)) {
      if (!ALLOWED_ATTRS.has(name)) continue;
      if (name.startsWith('on') || name === 'srcdoc' || name === 'style') continue;
      // id / class 严格字符白名单：挡掉引号逃逸、控制字符与超长注入，
      // 同时避免用户内容伪造页面模板/内联脚本使用的标识符。
      if (name === 'id' && !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value)) continue;
      if (name === 'class' && !/^[A-Za-z0-9_ -]{0,128}$/.test(value)) continue;
      if (URL_ATTRS.has(name)) {
        const safe = safeUrl(value);
        if (safe === null) continue; // 危险协议直接丢属性，而不是替换成 #
        attrs.push(`${name}="${escapeText(safe)}"`);
      } else {
        attrs.push(`${name}="${escapeText(value)}"`);
      }
    }
    // a 标签补 rel，避免 target 类滥用（target 本身不在白名单）
    if (rawName === 'a' && attrs.some(a => a.startsWith('href='))) {
      attrs.push('rel="noopener noreferrer"');
    }
    const suffix = (selfClose || VOID_TAGS.has(rawName)) ? ' /' : '';
    out += `<${rawName}${attrs.length ? ' ' + attrs.join(' ') : ''}${suffix}>`;
    if (!selfClose && !VOID_TAGS.has(rawName)) stack.push(rawName);
  }
  out += src.slice(last);
  // 补齐未闭合标签，避免 md 内容把页面模板结构撕开
  for (let i = stack.length - 1; i >= 0; i--) out += `</${stack[i]}>`;
  return out;
}
