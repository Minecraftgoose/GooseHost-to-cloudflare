// ===== 公开站点读取防护 =====
// 压测流量在进入站点服务前按来源与站点分别收敛。

import { checkRateLimit } from './rate-limit.js';
import { getClientIp, hitsSafeList, isPublicSitePath } from './block-rules.js';

const TOOL_UA = /\b(wrk|apachebench|ab\/|hey|vegeta|k6|locust|jmeter|siege|bombardier|autocannon|ghz|tsung|artillery|loadtest)\b/i;
const BUSTER_KEYS = ['_', '_t', 'cb', 't', 'timestamp', 'nonce', 'rnd', 'rand', 'cachebust', 'cache_bust'];

const DENY_HTML = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>429 - GooseHost</title><style>
*{margin:0;padding:0;box-sizing:border-box}body{min-height:100vh;display:flex;align-items:center;justify-content:center;
background:#0a0f0d;color:#eaf7f0;font-family:system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif}
div{text-align:center;padding:24px}h1{font-size:72px;line-height:1;color:#02ff8e}p{margin-top:16px;color:rgba(234,247,240,.55);font-size:14px}
@media(max-width:400px){h1{font-size:56px}}</style></head>
<body><div><h1>429</h1><p>请求过于频繁，请稍后再试</p></div></body></html>`;

export function isPublicSiteRead(method, pathParts) {
  return (method === 'GET' || method === 'HEAD') && !!pathParts[1] && isPublicSitePath(pathParts);
}

function pressureScore(request, url) {
  const ua = (request.headers.get('user-agent') || '').trim();
  let score = 0;
  if (TOOL_UA.test(ua)) score += 2;
  if (!ua || ua.length < 12) score += 1;
  const q = url.searchParams;
  if (BUSTER_KEYS.some(k => q.has(k)) || [...q.keys()].length > 6) score += 2;
  if (/no-cache|no-store/i.test(request.headers.get('cache-control') || '')) score += 1;
  if (!request.headers.get('accept-language')) score += 1;
  if (!request.headers.get('accept')) score += 1;
  return score;
}

function deny(resetIn) {
  const retry = Math.max(1, Math.min(60, Number(resetIn) || 60));
  return new Response(DENY_HTML, {
    status: 429,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Retry-After': String(retry),
    },
  });
}

/** @returns {Promise<Response|null>} null 表示放行 */
export async function shieldPublicSite(request, env, url, pathParts) {
  const ip = getClientIp(request);
  if (ip && hitsSafeList(ip, 'ip', env)) return null;

  const score = pressureScore(request, url);
  const sourceAction = score >= 2 ? 'site_read_strict' : 'site_read';
  const bySource = await checkRateLimit(request, env, sourceAction);
  if (!bySource.allowed) {
    console.warn('[site-shield] 拒绝', { action: sourceAction, slug: pathParts[1], score });
    return deny(bySource.resetIn);
  }
  // 此处继续是安全的：checkRateLimit 是 fail-closed 的，degraded 且 allowed:true
  // 只可能来自「binding 不可用但 SQL 计数成功」；fail-closed 的情形在上面已被 429 拦掉。
  // 改动 checkRateLimit 的降级语义时必须同步复核这一段。
  if (bySource.degraded) {
    console.warn('[site-shield] 来源计数降级（SQL 计数成功）', { action: sourceAction, source: bySource.source });
  }

  const bySite = await checkRateLimit(request, env, 'site_read_site', pathParts[1]);
  if (!bySite.allowed) {
    console.warn('[site-shield] 拒绝', { action: 'site_read_site', slug: pathParts[1], score });
    return deny(bySite.resetIn);
  }
  return null;
}
