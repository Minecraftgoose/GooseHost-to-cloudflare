// ===== 代理登录 =====

import { jsonResp } from '../utils/response.js';
import { captchaMeta, requireCaptcha } from '../utils/captcha.js';
import { readBody } from '../utils/guard.js';

export async function handleLogin(request, env, corsHeaders) {

  {
    const __b = await readBody(request, corsHeaders);
    if (__b.err) return __b.err;
    const body = __b.body;
    const cap = requireCaptcha(env, body);
    if (cap) return jsonResp(cap, 400, corsHeaders);
    const { email, password } = body;
    
    const res = await fetch(`${env.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        'apikey': env.SUPABASE_ANON_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ email, password, ...captchaMeta(body) })
    });
    const data = await res.json();
    
    return new Response(JSON.stringify(data), {
      status: res.status,
      headers: {
        'Content-Type': 'application/json',
        ...corsHeaders
      }
    });
  }
}