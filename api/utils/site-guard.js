// ===== 站点内容安全检测（两层） =====
//
// 第 1 层「基础」：纯本地、同步、零外部依赖的确定性组合规则。
//   只认「多信号同时命中」，单个关键词一律不拦 —— 用户的正常站点大量使用
//   localStorage / fetch / cookie，单条规则会大面积误杀。
//   命中即拒（这是明确判定，不是「出问题」）。
//
// 第 2 层「AI」：把截断后的源码交给模型判恶意。
//   「AI 出问题就放行」体现在每一条失败路径上：没配 key、超时、HTTP 错误、
//   空回复、非 JSON、字段缺失、verdict 不是明确的 malicious、以及任何抛错，
//   全部返回放行。模型只是补充判断，绝不成为发布的单点依赖。
//
// 两层都不把源码原文写进日志，只记录规则 id / 文件名 / 结果，避免日志二次泄露。

const MAX_FILE_CHARS = 6000;
const MAX_TOTAL_CHARS = 12000;
const DEFAULT_TIMEOUT_MS = 4000;

// ---------- 第 1 层：信号 ----------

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
  }
];

// 组合：单信号一律不拦。
// scope=file 要求同一文件内同时出现（最常见、误杀最低）；
// scope=site 允许跨文件拼装，但必须有 OBFUSCATION / FAKE_AUTH 这类强语义参与，
// 避免「A 文件导出设置 + B 文件上报统计」被误判成窃取。
const COMBOS = [
  { code: 'BASIC_CREDENTIAL_EXFIL', scope: 'file', need: ['HARVEST', 'EXFIL'] },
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
 * 纯同步函数；外层仍包 try/catch，真抛错时按「放行」处理（不阻断发布）。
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
    const hit = combo.need.every(id => combo.scope === 'file'
      ? perFile.some(p => p.signals.has(id))
      : site.has(id));
    if (hit) return { blocked: true, code: combo.code, signals: [...site] };
  }
  return { blocked: false, code: null, signals: [...site] };
}

// ---------- 第 2 层：AI ----------

const SYSTEM_PROMPT = [
  '你是静态网站托管平台的安全审核器。判断用户上传的网页/脚本源码是否为「凭证窃取钓鱼页」。',
  '恶意特征：全量读取 localStorage/sessionStorage/document.cookie 并外发；仿冒「会话已过期/重新验证」的登录框；',
  '把输入中的邮箱密码通过 sendBeacon / Image.src / fetch(no-cors) 发到第三方；用 atob+eval/Function 隐藏真实意图；',
  '硬编码平台 API Key 把窃取数据回写到另一个站点。',
  '正常特征：用 localStorage 存主题/存档/设置、用 fetch 请求自己的 API、普通登录表单、统计埋点、游戏代码、离线工具。',
  '单个正常特征不算恶意，必须有「窃取 + 外传」或「仿冒登录 + 外传」的组合证据。',
  '拿不准就判 safe。只输出一个 JSON 对象，不要 Markdown、不要解释文字：',
  '{"verdict":"safe|malicious","reason":"不超过40字"}'
].join('\n');

function keyChain(env) {
  return String(env.AI_API_KEYS || env.AI_API_KEY || '')
    .split(',').map(s => s.trim()).filter(Boolean);
}

function modelChain(env) {
  const raw = String(env.AI_MODEL || '').trim();
  const list = raw ? raw.split(',').map(s => s.trim()).filter(Boolean) : ['glm-4.7-flash'];
  return (list.length ? list : ['glm-4.7-flash']).slice(0, 2);
}

function buildPrompt(files) {
  let left = MAX_TOTAL_CHARS;
  const parts = [];
  for (const f of files) {
    if (left <= 0) break;
    const t = String(f.text || '').slice(0, Math.min(MAX_FILE_CHARS, left));
    left -= t.length;
    parts.push(`--- ${f.name} ---\n${t}`);
  }
  return parts.join('\n\n');
}

// 宽松解析：模型偶尔会裹一层 ```json 或加前后缀，只取第一个 {...}
function parseVerdict(text) {
  const s = String(text || '').trim();
  const m = s.match(/\{[\s\S]*?\}/);
  if (!m) return null;
  try {
    const v = JSON.parse(m[0]);
    return {
      verdict: String(v.verdict || '').toLowerCase(),
      reason: String(v.reason || '').slice(0, 120)
    };
  } catch { return null; }
}

async function callUpstream(base, key, model, prompt, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: prompt }
        ],
        max_tokens: 200,
        temperature: 0,
        stream: false
      }),
      signal: ctrl.signal
    });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (!text || !String(text).trim()) return { error: '空回复' };
    return { text: String(text).trim() };
  } catch (e) {
    return { error: e?.name === 'AbortError' ? '超时' : (e?.message || String(e)) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * AI 层。只有「明确判 malicious」才拒；其余全部放行。
 * 返回 { blocked, reason, degraded, detail }
 */
export async function aiScan(env, files) {
  const allow = (detail, degraded = true) => ({ blocked: false, reason: '', degraded, detail });
  try {
    if (String(env.AI_SCAN_ENABLED || '').toLowerCase() === 'off') return allow('已关闭', false);
    const keys = keyChain(env);
    if (!keys.length) return allow('未配置 AI_API_KEYS');

    const base = String(env.AI_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4').replace(/\/$/, '');
    const timeout = Math.min(15000, Math.max(500, Number(env.AI_SCAN_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS));
    const budget = Date.now() + Math.round(timeout * 1.5);
    const prompt = buildPrompt(files);
    const errors = [];
    const key = keys[0]; // 检测只用一个 key，避免多 key 重试把部署拖慢

    for (const model of modelChain(env)) {
      const left = budget - Date.now();
      if (left <= 300) break;
      const r = await callUpstream(base, key, model, prompt, Math.min(left, timeout));
      if (r.text) {
        const v = parseVerdict(r.text);
        // 解析失败 / 非 malicious / 字段缺失 —— 一律放行
        if (!v || v.verdict !== 'malicious') return allow(v ? `verdict=${v.verdict}` : '无法解析', !v);
        return { blocked: true, reason: v.reason || '内容疑似凭证窃取', degraded: false, detail: model };
      }
      errors.push(`${model}:${r.error}`);
    }
    return allow(errors.slice(-2).join(' | '));
  } catch (e) {
    return allow(`异常:${e?.message || String(e)}`);
  }
}

// ---------- 对外统一入口 ----------

const BLOCK_MESSAGE = {
  basic: '内容包含疑似窃取凭证或仿冒登录的代码，未通过安全检测',
  ai: '内容未通过安全检测'
};

/**
 * @param {object} env      Worker env（复用现有 AI_BASE_URL / AI_MODEL / AI_API_KEYS）
 * @param {Array}  files    [{ name, text }]，二进制文件不要传进来
 * @param {object} meta     { slug, type, userId } 仅用于日志
 * @returns {Promise<{blocked:boolean, layer:string|null, code:string|null, reason:string, degraded:boolean, signals:string[]}>}
 */
const pass = (signals = [], degraded = false) => ({
  blocked: false, layer: null, code: null, reason: '', degraded, signals
});

export async function guardSiteContent(env, files, meta = {}) {
  try {
    return await guardInner(env, files, meta);
  } catch (e) {
    // 最外层兜底：检测本身绝不能让发布变成 500。
    console.warn('[site-guard] unexpected error, allow', { slug: meta?.slug, error: e?.message });
    return pass([], true);
  }
}

async function guardInner(env, files, meta) {
  const list = (Array.isArray(files) ? files : [])
    .filter(f => f && typeof f.text === 'string' && f.text.length)
    .map(f => ({ name: String(f.name || 'unnamed').slice(0, 120), text: f.text }));

  if (!list.length) return pass();

  // 第 1 层
  let basic;
  try {
    // BASIC_SCAN_ENABLED=off 是误杀时的紧急旁路（默认开启，一般不设）。
    const basicOn = String(env?.BASIC_SCAN_ENABLED || '').toLowerCase() !== 'off';
    basic = basicOn ? basicScan(list) : { blocked: false, signals: [] };
  } catch (e) {
    console.warn('[site-guard] basic error, allow', { slug: meta.slug, error: e?.message });
    basic = { blocked: false, signals: [] };
  }
  if (basic.blocked) {
    console.warn('[site-guard] blocked by basic', {
      slug: meta.slug, type: meta.type, code: basic.code,
      signals: basic.signals, files: list.map(f => f.name)
    });
    return {
      blocked: true, layer: 'basic', code: basic.code,
      reason: BLOCK_MESSAGE.basic, degraded: false, signals: basic.signals
    };
  }

  // 第 2 层（基础层放行后才跑，省调用；AI 任何问题都放行）
  const ai = await aiScan(env, list);
  if (ai.blocked) {
    console.warn('[site-guard] blocked by ai', { slug: meta.slug, type: meta.type, detail: ai.detail });
    return {
      blocked: true, layer: 'ai', code: 'AI_MALICIOUS',
      reason: `${BLOCK_MESSAGE.ai}：${ai.reason}`, degraded: false, signals: basic.signals
    };
  }
  if (ai.degraded) {
    console.warn('[site-guard] ai degraded, allow', { slug: meta.slug, detail: ai.detail });
  }
  return pass(basic.signals, ai.degraded);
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
    } catch { /* 单个文件解码失败不影响其余文件 */ }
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
