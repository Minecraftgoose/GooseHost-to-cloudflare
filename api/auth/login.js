// ===== 代理登录 =====

import { jsonResp, makeResponse } from '../utils/response.js';
import { captchaMeta, requireCaptcha } from '../utils/captcha.js';
import { readBody } from '../utils/guard.js';
import { fetchWithTimeout } from '../utils/fetch-with-timeout.js';

export async function handleLogin(request, env, corsHeaders) {

  {
    const __b = await readBody(request, corsHeaders);
    if (__b.err) return __b.err;
    const body = __b.body;
    const cap = requireCaptcha(env, body);
    if (cap) return jsonResp(cap, 400, corsHeaders);
    const { email, password } = body;
    
    const res = await fetchWithTimeout(`${env.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        'apikey': env.SUPABASE_ANON_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ email, password, ...captchaMeta(body) })
    }, env);
    const data = await res.json();
    
    // 含 access_token / refresh_token，必须 no-store + nosniff
    return makeResponse(JSON.stringify(data), { status: res.status, corsHeaders });
  }
}