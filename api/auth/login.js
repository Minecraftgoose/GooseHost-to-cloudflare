// ===== 代理登录 =====

import { checkRateLimit } from '../utils/rate-limit.js';
import { jsonResp } from '../utils/response.js';
import { captchaMeta, requireCaptcha } from '../utils/captcha.js';
import { readBody } from '../utils/guard.js';

export async function handleLogin(request, env, corsHeaders) {
  const rl_ip = await checkRateLimit(request, env, 'login');
  if (!rl_ip.allowed) {
    return jsonResp({
      error: rl_ip.locked
        ? `操作过于频繁，请在 ${Math.ceil(rl_ip.resetIn / 60)} 分钟后重试`
        : `请求过于频繁，请在 ${Math.ceil(rl_ip.resetIn)} 秒后重试`,
      retryAfter: Math.ceil(rl_ip.resetIn)
    }, 429, corsHeaders);
  }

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