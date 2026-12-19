// ===== 刷新登录会话 =====

import { jsonResp, makeResponse } from '../utils/response.js';
import { readBody } from '../utils/guard.js';
import { fetchWithTimeout } from '../utils/fetch-with-timeout.js';

export async function handleRefresh(request, env, corsHeaders) {

  const __b = await readBody(request, corsHeaders);
  if (__b.err) return __b.err;
  const body = __b.body;
  const refresh_token = (body?.refresh_token || '').trim();
  if (!refresh_token) {
    return jsonResp({ error: '缺少 refresh_token' }, 400, corsHeaders);
  }

  try {
    const res = await fetchWithTimeout(`${env.SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: {
        'apikey': env.SUPABASE_ANON_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ refresh_token }),
    }, env);
    const data = await res.json();
    // 含 access_token / refresh_token，必须 no-store + nosniff
    return makeResponse(JSON.stringify(data), { status: res.status, corsHeaders });
  } catch (err) {
    return jsonResp({ error: err.message }, 500, corsHeaders);
  }
}
