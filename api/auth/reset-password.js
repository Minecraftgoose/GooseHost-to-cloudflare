// ===== 重置密码：用邮件里的 token 设置新密码 =====

import { jsonResp } from '../utils/response.js';
import { readBody } from '../utils/guard.js';
import { fetchWithTimeout } from '../utils/fetch-with-timeout.js';

export async function handleResetPassword(request, env, corsHeaders) {

  const __b = await readBody(request, corsHeaders);
  if (__b.err) return __b.err;
  const body = __b.body;

  const token = (body?.token || '').trim();
  const password = body?.password || '';

  if (!token) {
    return jsonResp({ error: '无效的重置链接' }, 400, corsHeaders);
  }
  if (!password || password.length < 6) {
    return jsonResp({ error: '密码至少 6 位' }, 400, corsHeaders);
  }

  try {
    const res = await fetchWithTimeout(`${env.SUPABASE_URL}/auth/v1/user`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        'apikey': env.SUPABASE_ANON_KEY,
      },
      body: JSON.stringify({ password }),
    }, env);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return jsonResp({
        error: data.msg || data.message || data.error || data.error_code || '重置失败，链接可能已过期',
        error_code: typeof data.error_code === 'string' ? data.error_code : undefined,
      }, res.status, corsHeaders);
    }
    return jsonResp({ success: true }, 200, corsHeaders);
  } catch (err) {
    return jsonResp({ error: '重置失败，请重试' }, 500, corsHeaders);
  }
}
