// ===== 忘记密码：发送重置邮件 =====

import { jsonResp } from '../utils/response.js';
import { readBody, requireRateLimit } from '../utils/guard.js';
import { captchaMeta, requireCaptcha } from '../utils/captcha.js';
import { fetchWithTimeout } from '../utils/fetch-with-timeout.js';

const RESET_PAGE = 'https://host.goose.gs.cn/reset-password.html';
const NEUTRAL_MESSAGE = '如果该邮箱已注册，重置链接已发送，请查收邮件';

export async function handleForgotPassword(request, env, corsHeaders) {

  const __b = await readBody(request, corsHeaders);
  if (__b.err) return __b.err;
  const body = __b.body;

  const cap = requireCaptcha(env, body);
  if (cap) return jsonResp(cap, 400, corsHeaders);

  const email = (body?.email || '').trim().toLowerCase();
  if (!email || !/^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{1,64}$/.test(email)) {
    return jsonResp({ error: '邮箱格式不正确' }, 400, corsHeaders);
  }

  const __limited = await requireRateLimit(request, env, 'forgot_email', email, corsHeaders);
  if (__limited) return __limited;

  // 邮箱是否存在的判定交给 GoTrue：它自身防枚举，不存在也返回 200。
  try {
    const rec = await fetchWithTimeout(`${env.SUPABASE_URL}/auth/v1/recover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: env.SUPABASE_ANON_KEY },
      body: JSON.stringify({ email, redirect_to: RESET_PAGE, ...captchaMeta(body) }),
    }, env);
    if (!rec.ok) {
      const d = await rec.json().catch(() => ({}));
      return jsonResp({
        error: d.msg || d.message || d.error || d.error_code || '重置邮件发送失败，请稍后再试',
        error_code: typeof d.error_code === 'string' ? d.error_code : undefined,
      }, rec.status, corsHeaders);
    }
    return jsonResp({ success: true, message: NEUTRAL_MESSAGE }, 200, corsHeaders);
  } catch (err) {
    console.error('[forgot-password] recover failed:', err.message);
    return jsonResp({ error: '发送失败，请稍后再试' }, 500, corsHeaders);
  }
}
