// ===== CORS 配置 =====
//
// 默认【白名单模式】：只有登记过的来源能用浏览器直接调 API。
// 需要任意来源接入时显式设 CORS_ALLOW_ALL = "on"，并用 CORS_EXTRA_ORIGINS
// 登记本域子域之外的来源（如 *.pages.dev、localhost）。

// 白名单模式下精确匹配的来源；另有同站子域通配（下方）与 CORS_EXTRA_ORIGINS
const ALLOWED_ORIGINS = [
  'https://host.goose.gs.cn',
  'https://www.host.goose.gs.cn',
];

// 全开模式：* 通配。
// 注意：* 与 Access-Control-Allow-Credentials: true 互斥，
// 但本服务不用 Cookie、只认 Authorization 头，所以不受影响。
const WILDCARD = '*';

// 同站子域通配：只要 host 是 goose.gs.cn 本身或其子域就放行。
// 仅在白名单模式下生效（*.pages.dev 不在此列，需用 CORS_EXTRA_ORIGINS 登记）。
function isSameSiteOrigin(origin) {
  if (!origin) return false;
  let h;
  try { h = new URL(origin).host.toLowerCase(); } catch { return false; }
  return h === 'goose.gs.cn' || h.endsWith('.goose.gs.cn');
}

function extraOrigins(env) {
  return String((env && env.CORS_EXTRA_ORIGINS) || '')
    .split(',').map(x => x.trim()).filter(Boolean);
}

function allowAll(env) {
  // 未配置时默认白名单；显式设为 "on" 才全开
  return String((env && env.CORS_ALLOW_ALL) || 'off').toLowerCase() === 'on';
}

// 自定义响应头：跨域时默认只暴露 7 个「安全」头，
// 想读自定义头必须在 Expose-Headers 里点名，否则 res.headers.get() 一律返回 null。
const EXPOSE_HEADERS = [
  'X-Copilot-Model',
  'X-Copilot-Key',
  'X-Copilot-Fallback',
  'X-Copilot-Elapsed',
  'Retry-After'
].join(', ');

/**
 * 白名单模式下的来源判定。
 * ⚠️ 不在白名单时不能回落成 ALLOWED_ORIGINS[0]：
 *    浏览器拿到的 Allow-Origin 与自己的 Origin 不匹配 → CORS 校验失败 →
 *    fetch 直接抛 "NetworkError when attempting to fetch resource"，
 *    而 NetworkError 不携带任何状态码，用户根本无从判断是 429、500 还是域名没配对。
 */
function resolveOrigin(request, env) {
  const origin = request.headers.get('Origin') || '';
  if (!origin) return ALLOWED_ORIGINS[0];          // 同源 / 服务端直调
  const extra = extraOrigins(env);
  if (ALLOWED_ORIGINS.includes(origin) || extra.includes(origin) || isSameSiteOrigin(origin)) {
    return origin;                                  // 精确回显，浏览器才认
  }
  return null;                                      // 未登记来源；上层回显 fallback 并打拒绝标记
}

function getCorsHeaders(request, env) {
  // ---- 全开模式：任何来源都放行 ----
  if (allowAll(env)) {
    return {
      'Access-Control-Allow-Origin': WILDCARD,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Expose-Headers': EXPOSE_HEADERS,
      'Access-Control-Max-Age': '86400',
    };
  }

  // ---- 白名单模式 ----
  const allowed = resolveOrigin(request, env);
  if (!allowed) {
    // 非法来源：仍回显 fallback 让浏览器给出可读的 CORS 错误，并打标记便于排查。
    // 注意这不是服务端准入控制，Authorization 才是；业务照常执行。
    return {
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'X-Copilot-Cors-Origin-Rejected': '1',
      'Access-Control-Max-Age': '86400',
    };
  }
  return {
    'Access-Control-Allow-Origin': allowed,
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Expose-Headers': EXPOSE_HEADERS,
    'Access-Control-Max-Age': '86400',
  };
}

export { ALLOWED_ORIGINS, getCorsHeaders };
