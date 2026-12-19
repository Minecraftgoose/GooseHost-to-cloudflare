// ===== 公开站点读取防护 =====
//
// 只负责「按压力分选择限流档位」，判定与 429 响应统一由 requireRateLimit 产出。
// 档位来自路由表的 rate 声明，本文件不再硬编码档名，也不再直接调 checkRateLimit。

import { hitsSafeList, isPublicSitePath } from './block-rules.js';
import { getClientIp } from './block-rules.js';
import { requireRateLimit } from './guard.js';

const TOOL_UA = /\b(wrk|apachebench|ab\/|hey|vegeta|k6|locust|jmeter|siege|bombardier|autocannon|ghz|tsung|artillery|loadtest)\b/i;
const BUSTER_KEYS = ['_', '_t', 'cb', 't', 'timestamp', 'nonce', 'rnd', 'rand', 'cachebust', 'cache_bust'];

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

/** @returns {Promise<Response|null>} null 表示放行，Response 为统一 429 */
export async function shieldPublicSite(request, env, url, pathParts, corsHeaders, route) {
  const ip = getClientIp(request);
  // 安全名单里的 IP（内部/压测白名单）明确跳过站点限流：这是刻意设计，
  // 不是"取不到 IP 就放行"——后者已由 checkRateLimit 的 fail-closed 兜住。
  if (ip && hitsSafeList(ip, 'ip', env)) return null;

  const score = pressureScore(request, url);
  const strict = score >= 2;
  const actions = Array.isArray(route?.rate) ? route.rate : (route?.rate ? [route.rate] : []);

  for (const declared of actions) {
    // 压测特征明显时，把宽松的来源档换成严格档
    const action = (declared === 'site_read' && strict) ? 'site_read_strict' : declared;
    const keyExtra = action === 'site_read_site' ? pathParts[1] : null;
    const limited = await requireRateLimit(request, env, action, keyExtra, corsHeaders);
    if (limited) {
      console.warn('[site-shield] 拒绝', { action, slug: pathParts[1], score });
      return limited;
    }
  }
  return null;
}
