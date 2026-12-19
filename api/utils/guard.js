// ===== 统一请求闸门：体读取 / 限流 / 身份 =====

import { jsonResp } from './response.js';
import { checkRateLimit } from './rate-limit.js';
import { getUserId, bearerToken } from './jwt.js';
import { getRequestUid } from './request-context.js';

// 每请求只解析一次凭证：WeakMap 以 request 为键，存 Promise 以便并发复用。
const uidPromises = new WeakMap();

/** 会话身份的唯一解析入口。闸门链调用后把 UID 写入请求上下文，handler 一律读上下文。 */
export async function resolveSessionUid(request, env) {
  if (!bearerToken(request)) return null;   // 公开接口无凭证时零成本返回
  const cached = getRequestUid(request);
  if (cached) return cached;
  let p = uidPromises.get(request);
  if (!p) {
    p = Promise.resolve().then(() => getUserId(request, env));
    uidPromises.set(request, p);
  }
  return await p;
}

/** 请求体硬上限：任何 JSON 入口都不得先解码再校验。 */
export const DEFAULT_BODY_LIMIT = 2 * 1024 * 1024;

/** 读取 JSON，Content-Length 与 UTF-8 字节数双重前置校验。 */
export async function readJson(request, limit = DEFAULT_BODY_LIMIT, allowEmpty = false) {
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > limit) return { error: { error: '请求体过大' }, status: 413 };
  let text;
  try { text = await request.text(); } catch { return { error: { error: '请求体读取失败' }, status: 400 }; }
  // 字符数超过上限必然字节数也超过；接近上限时再按 UTF-8 字节数精确判定（中文占 3 字节）。
  if (text.length > limit || new TextEncoder().encode(text).byteLength > limit) {
    return { error: { error: '请求体过大' }, status: 413 };
  }
  if (allowEmpty && !text.trim()) return { body: {} };
  try { return { body: JSON.parse(text) }; }
  catch { return { error: { error: 'Invalid JSON body' }, status: 400 }; }
}

/** handler 统一入口：返回可直接 return 的 4xx 响应，或解析后的 body。 */
export async function readBody(request, corsHeaders, opts = {}) {
  const r = await readJson(request, opts.limit || DEFAULT_BODY_LIMIT, !!opts.allowEmpty);
  if (r.error) return { err: jsonResp(r.error, r.status, corsHeaders) };
  return { body: r.body };
}

/** 限流统一入口：组件故障一律拒绝，不再有静默放行。 */
export async function requireRateLimit(request, env, action = 'normal', keyExtra = null, corsHeaders = {}) {
  const rl = await checkRateLimit(request, env, action, keyExtra);
  if (rl.allowed) return null;
  const retry = Math.max(1, Math.ceil(rl.resetIn || 60));
  return jsonResp({
    error: rl.locked
      ? `操作过于频繁，请在 ${Math.ceil((rl.resetIn || 60) / 60)} 分钟后重试`
      : '请求过于频繁，请稍后再试',
    retryAfter: retry,
  }, 429, { ...corsHeaders, 'Retry-After': String(retry) });
}

