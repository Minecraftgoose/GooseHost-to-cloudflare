// ===== 通用响应 =====

/** API JSON 响应统一带基础安全头，避免被缓存或按其它 MIME 解析。 */
const BASE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function jsonResp(data, status, corsHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...BASE_HEADERS, ...corsHeaders }
  });
}

export { jsonResp };
