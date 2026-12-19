// ===== 统一 Supabase RPC 调用 =====

const DEFAULT_RPC_TIMEOUT_MS = 8000;

/** 超时统一在此收口：挂起的 RPC 不得长期占用 isolate。 */
function rpcTimeoutMs(env) {
  const n = Number(env?.RPC_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.max(n, 1000), 30000) : DEFAULT_RPC_TIMEOUT_MS;
}

/** 所有直接 POST /rest/v1/rpc/<fn> 的调用点共用这一份实现。
 *  opts.timeoutMs 可对单次调用收紧超时（如闸门链的限流 RPC）。 */
export async function callRpc(env, fn, args = {}, opts = {}) {
  const base = String(env?.SUPABASE_URL || '').replace(/\/$/, '');
  const key = String(env?.SUPABASE_SERVICE_ROLE_KEY || '');
  if (!base || !key) throw new Error('缺少 SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 配置');

  const ms = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : rpcTimeoutMs(env);
  const res = await fetch(`${base}/rest/v1/rpc/${fn}`, {
    signal: AbortSignal.timeout(ms),
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${key}`,
      'apikey': key,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`${fn} HTTP ${res.status}: ${detail.slice(0, 160)}`);
  }
  return await res.json();
}
