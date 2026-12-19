// ===== 站点内容安全检测（基础层） =====
//
// 纯本地、同步、零外部依赖的确定性组合规则。不发网络请求、不读任何 AI 配置。
// 只认「多信号同时命中」，单个关键词一律不拦 —— 用户的正常站点大量使用
// localStorage / fetch / cookie，单条规则会大面积误杀。
//
// 不把源码原文写进日志，只记录规则 id / 文件名 / 结果，避免日志二次泄露。
// 检测本身异常时拒绝发布，不允许检测挂掉等于防护消失。

// ---------- 信号 ----------

// 注意：HARVEST 只认「全量读取」存储/ cookie，不是「用了 localStorage」。
// localStorage.getItem('theme') 这类正常用法不会命中。
const SIGNALS = [
  {
    id: 'HARVEST',
    re: /Object\.(?:keys|entries|values)\s*\(\s*(?:window\.)?(?:localStorage|sessionStorage)\b|JSON\.stringify\s*\(\s*(?:window\.)?(?:localStorage|sessionStorage)\b|for\s*\([^)]*\b(?:in|of)\b[^)]*(?:localStorage|sessionStorage)\b|\bdocument\.cookie\b/i
  },
  {
    id: 'EXFIL',
    re: /\bnavigator\.sendBeacon\s*\(|\bnew\s+Image\s*\(\s*\)\s*\.src\s*=|new\s+Image\s*\(\s*\)\s*\[\s*['"]src['"]\s*\]|\bfetch\s*\([^;]{0,300}?(?:no-cors|keepalive)|\.send\s*\(\s*(?:JSON\.stringify|btoa|encodeURIComponent)/i
  },
  {
    id: 'OBFUSCATION',
    // atob→eval 与 eval→atob 两种书写顺序都要认（new Function(atob(s)) 很常见）
    re: /\batob\s*\([^)]{0,200}[\s\S]{0,300}?(?:\beval\s*\(|new\s+Function\s*\(|\bFunction\s*\()|(?:\beval\s*\(|new\s+Function\s*\(|\bFunction\s*\()[\s\S]{0,300}?\batob\s*\(|\.split\s*\(\s*['"]['"]\s*\)\s*\.reverse\s*\(\s*\)\s*\.join|(?:String\.fromCharCode\s*\([^)]*\)\s*\+){4,}/i
  },
  {
    id: 'FAKE_AUTH',
    re: /会话已过期|重新验证|重新登录以继续|请重新输入密码|验证账号以继续|session\s+expired|verify\s+your\s+account|re-?enter\s+your\s+password/i,
    and: /type\s*=\s*["']password["']|type\s*:\s*["']password["']|\.type\s*=\s*["']password["']|['"]password['"]\s*\)/i
  },
  {
    id: 'INPUT_EXFIL',
    re: /(?:addEventListener\s*\(\s*['"]input['"]|oninput\s*=|onkeyup\s*=|\.oninput\s*=)/i,
    and: /\bnavigator\.sendBeacon\s*\(|\bnew\s+Image\s*\(\s*\)\s*\.src\s*=|\bfetch\s*\([^;]{0,300}?(?:no-cors|keepalive)/i
  },
  {
    // 硬编码平台凭证：单独出现不拦（用户会贴自己的 key，属于该提醒而非该拒绝），
    // 但它是「伪装成平台工具回传数据」的强辅助信号。
    id: 'PLATFORM_KEY',
    re: /\bgooseh-[A-Za-z0-9_-]{20,}|Bearer\s+eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/i
  },
  {
    // 外传目标是「硬编码的绝对外部 URL」。相对路径（/api/stat、/pixel.gif）
    // 属于站内埋点 / 备份导出，不算外传；本平台两个主域与本地地址同样排除。
    // 旧主域仍承载 status / dev.macos 旁站，属于自有域，不能当外传目标。
    id: 'EXTERNAL_URL',
    re: /['"`]https?:\/\/(?![^'"`\s]*(?:goose\.gs\.cn|goose\.cc\.cd|localhost|127\.0\.0\.1))[^'"`\s]{4,}['"`]/i
  }
];

// 组合：单信号一律不拦。
// scope=file 要求同一文件内同时出现（最常见、误杀最低）；
// scope=site 允许跨文件拼装，但必须有 OBFUSCATION / FAKE_AUTH 这类强语义参与，
// 避免「A 文件导出设置 + B 文件上报统计」被误判成窃取。
const COMBOS = [
  { code: 'BASIC_CREDENTIAL_EXFIL', scope: 'file', need: ['HARVEST', 'EXFIL', 'EXTERNAL_URL'] },
  { code: 'BASIC_FAKE_LOGIN_EXFIL', scope: 'file', need: ['FAKE_AUTH', 'EXFIL'] },
  { code: 'BASIC_LIVE_KEYSTROKE', scope: 'file', need: ['FAKE_AUTH', 'INPUT_EXFIL'] },
  { code: 'BASIC_OBFUSCATED_HARVEST', scope: 'site', need: ['OBFUSCATION', 'HARVEST', 'EXFIL'] },
  { code: 'BASIC_OBFUSCATED_KEY', scope: 'site', need: ['OBFUSCATION', 'PLATFORM_KEY', 'EXFIL'] },
  { code: 'BASIC_FAKE_LOGIN_SPLIT', scope: 'site', need: ['FAKE_AUTH', 'EXFIL', 'PLATFORM_KEY'] }
];

function signalsOf(text) {
  const out = new Set();
  for (const s of SIGNALS) {
    if (!s.re.test(text)) continue;
    if (s.and && !s.and.test(text)) continue;
    out.add(s.id);
  }
  return out;
}

/**
 * 基础层。返回 { blocked, code, signals }。
 * 纯同步函数；外层仍包 try/catch，检测异常时按 fail-closed 拒绝发布。
 */
export function basicScan(files) {
  const perFile = [];
  const site = new Set();
  for (const f of files) {
    const s = signalsOf(String(f.text || ''));
    perFile.push({ name: f.name, signals: s });
    for (const x of s) site.add(x);
  }
  for (const combo of COMBOS) {
    const hit = combo.scope === 'file'
      ? perFile.some(p => combo.need.every(id => p.signals.has(id)))
      : combo.need.every(id => site.has(id));
    if (hit) return { blocked: true, code: combo.code, signals: [...site] };
  }
  return { blocked: false, code: null, signals: [...site] };
}

// ---------- 对外统一入口 ----------

const BLOCK_MESSAGE = '内容包含疑似窃取凭证或仿冒登录的代码，未通过安全检测';

// 统一返回结构：{ blocked, layer, code, reason, degraded, signals }
// layer 只会是 'basic' 或 null，degraded 仅在检测不可用时为 true。
const pass = (signals = []) => ({
  blocked: false, layer: null, code: null, reason: '', degraded: false, signals
});

/**
 * @param {object} env      Worker env（仅读 BASIC_SCAN_ENABLED，不读任何 AI 变量）
 * @param {Array}  files    [{ name, text }]，二进制文件不要传进来
 * @param {object} meta     { slug, type, userId } 仅用于日志
 * @returns {Promise<{blocked:boolean, layer:string|null, code:string|null, reason:string, degraded:boolean, signals:string[]}>}
 */
export async function guardSiteContent(env, files, meta = {}) {
  try {
    const list = (Array.isArray(files) ? files : [])
      .filter(f => f && typeof f.text === 'string' && f.text.length)
      .map(f => ({ name: String(f.name || 'unnamed').slice(0, 120), text: f.text }));

    if (!list.length) return pass();

    // BASIC_SCAN_ENABLED=off 是误杀时的显式旁路，写入审计日志。
    const basicOn = String(env?.BASIC_SCAN_ENABLED || '').toLowerCase() !== 'off';
    if (!basicOn) console.warn('[site-guard] 检测旁路已开启', { slug: meta?.slug });
    const basic = basicOn ? basicScan(list) : { blocked: false, signals: [] };

    if (basic.blocked) {
      console.warn('[site-guard] blocked by basic', {
        slug: meta?.slug, type: meta?.type, code: basic.code,
        signals: basic.signals, files: list.map(f => f.name)
      });
      return {
        blocked: true, layer: 'basic', code: basic.code,
        reason: BLOCK_MESSAGE, degraded: false, signals: basic.signals
      };
    }
    return pass(basic.signals);
  } catch (e) {
    console.error('[site-guard] 检测异常，拒绝发布', { slug: meta?.slug, error: e?.message });
    return {
      blocked: true, layer: 'basic', code: 'SCAN_UNAVAILABLE',
      reason: '内容检测暂不可用，请稍后重试', degraded: true, signals: [],
    };
  }
}

/** 把项目站 zip 解压后的 [[path, Uint8Array]] 转成可检测的文本文件。
 *  wasm / 含 NUL 的二进制跳过（不参与检测，也不因此报错）。 */
export function textFilesFromProject(entries) {
  const out = [];
  const dec = new TextDecoder('utf-8', { fatal: false });
  for (const [path, data] of entries) {
    const ext = String(path).split('.').pop().toLowerCase();
    if (ext === 'wasm' || !data || !data.length) continue;
    // 二进制粗判：前 8KB 内出现 NUL 就跳过
    const probe = data.subarray(0, Math.min(8192, data.length));
    if (probe.includes(0)) continue;
    try {
      out.push({ name: path, text: dec.decode(data) });
    } catch (e) { throw new Error('文件解码失败: ' + path); }
  }
  return out;
}

/** 调用方统一用的响应构造，避免 5 个入口各写一遍。 */
export function guardResponse(verdict, corsHeaders, jsonResp) {
  return jsonResp({
    error: verdict.reason,
    code: verdict.code,
    layer: verdict.layer
  }, 400, corsHeaders);
}
