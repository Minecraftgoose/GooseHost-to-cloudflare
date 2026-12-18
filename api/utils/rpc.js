// ===== 统一 Supabase RPC 调用 =====

/** 所有直接 POST /rest/v1/rpc/<fn> 的调用点共用这一份实现。 */
export async function callRpc(env, fn, args = {}) {
  const base = String(env?.SUPABASE_URL || '').replace(/\/$/, '');
  const key = String(env?.SUPABASE_SERVICE_ROLE_KEY || '');
  if (!base || !key) throw new Error('缺少 SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 配置');

  const res = await fetch(`${base}/rest/v1/rpc/${fn}`, {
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
