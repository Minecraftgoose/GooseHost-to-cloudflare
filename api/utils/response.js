// ===== 通用响应 =====
//
// 所有出站响应都从这里构造：基础安全头只维护一份，
// 个别需要缓存或自定义 MIME 的响应用 opts 显式覆盖，而不是另起一套 headers。

/** API JSON 响应统一带基础安全头，避免被缓存或按其它 MIME 解析。 */
const BASE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

/**
 * 统一响应构造器。
 * @param {BodyInit|null} body
 * @param {{status?:number, contentType?:string, cache?:string|null,
 *          corsHeaders?:object, headers?:object}} opts
 *   contentType 默认 JSON；cache 传 null 表示不输出 Cache-Control；
 *   headers 最后合并，用于放业务自定义头（如 Retry-After / X-Copilot-Model）。
 */
export function makeResponse(body, opts = {}) {
  const {
    status = 200,
    contentType = 'application/json; charset=utf-8',
    cache = 'no-store',
    corsHeaders = {},
    headers = {},
  } = opts;
  const out = { ...BASE_HEADERS, 'Content-Type': contentType, ...corsHeaders, ...headers };
  if (cache) {
    if (!('Cache-Control' in headers)) out['Cache-Control'] = cache;
  } else {
    delete out['Cache-Control'];
  }
  return new Response(body, { status, headers: out });
}

function jsonResp(data, status, corsHeaders = {}) {
  return makeResponse(JSON.stringify(data), { status, corsHeaders });
}

export { jsonResp };
