// ===== 忘记密码：发送重置邮件 =====

import { checkRateLimit } from '../utils/rate-limit.js';
import { jsonResp } from '../utils/response.js';
import { fetchEmailMap } from '../utils/email-map.js';
import { captchaMeta, requireCaptcha } from '../utils/captcha.js';

const RESET_PAGE = 'https://host.goose.gs.cn/reset-password.html';

export async function handleForgotPassword(request, env, corsHeaders) {
  const rl_ip = await checkRateLimit(request, env, 'forgot_ip');
  if (!rl_ip.allowed) {
    return jsonResp({ error: `请求过于频繁，请在 ${Math.ceil(rl_ip.resetIn / 60)} 分钟后重试，有问题请联系support@mail.goose.gs.cn` }, 429, corsHeaders);
  }

  let body;
  try { body = await request.json(); } catch {
    return jsonResp({ error: 'Invalid JSON body' }, 400, corsHeaders);
  }

  const cap = requireCaptcha(env, body);
  if (cap) return jsonResp(cap, 400, corsHeaders);

  const email = (body?.email || '').trim().toLowerCase();
  if (!email || !/^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{1,64}$/.test(email)) {
    return jsonResp({ error: '邮箱格式不正确' }, 400, corsHeaders);
  }

  const rl_email = await checkRateLimit(request, env, 'forgot_email', email);
  if (!rl_email.allowed) {
    return jsonResp({ error: '该邮箱请求过于频繁，请稍后再试' }, 429, corsHeaders);
  }

  try {
    const map = await fetchEmailMap(env);
    const emailExists = Object.values(map).includes(email);
    if (!emailExists) {
      return jsonResp({
        success: true,
        message: '如果该邮箱已注册，重置链接已发送，请查收邮件'
      }, 200, corsHeaders);
    }

    const rec = await fetch(`${env.SUPABASE_URL}/auth/v1/recover`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: env.SUPABASE_ANON_KEY,
      },
      body: JSON.stringify({ email, redirect_to: RESET_PAGE, ...captchaMeta(body) }),
    });
    // /auth/v1/recover 同样受 captcha protection 保护。以前不看响应就一律
    // 回「已发送」，token 过期或密钥不对时会提示成功却永远收不到邮件。
    if (!rec.ok) {
      const d = await rec.json().catch(() => ({}));
      return jsonResp({
        error: d.msg || d.message || d.error || d.error_code || '重置邮件发送失败，请稍后再试',
        error_code: typeof d.error_code === 'string' ? d.error_code : undefined,
      }, rec.status, corsHeaders);
    }
    return jsonResp({
      success: true,
      message: '重置链接已发送，请检查收件箱'
    }, 200, corsHeaders);
  } catch (err) {
    return jsonResp({ error: '发送失败，请稍后再试' }, 500, corsHeaders);
  }
}
