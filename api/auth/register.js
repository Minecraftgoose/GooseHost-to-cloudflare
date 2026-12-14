// ===== 用户注册 =====

import { checkRateLimit } from '../utils/rate-limit.js';
import { fetchEmailMap, saveEmailMap } from '../utils/email-map.js';
import { jsonResp } from '../utils/response.js';
import { assertEmailAllowed } from './email-guard.js';
import {
  duplicateEmailMessage, hasDuplicateEmailError, isObfuscatedSignup,
} from '../utils/signup-guard.js';
import { recordSignupIp } from '../utils/signup-ip.js';
import { captchaMeta, requireCaptcha } from '../utils/captcha.js';

export async function handleRegister(request, env, corsHeaders) {
  // Check per-IP registration limit (5 per hour)
  const rl_ip = await checkRateLimit(request, env, 'reg_ip');
  if (!rl_ip.allowed) {
    return jsonResp({ error: '注册过于频繁，请稍后再试' }, 429, corsHeaders);
  }
  
  const rl = await checkRateLimit(request, env, 'create');
  if (!rl.allowed) {
    return jsonResp({
      error: `GooseHost被你的手速气死了，请在 ${Math.ceil((rl.resetIn || 60) / 60)} 分钟后重试`,
      retryAfter: Math.ceil(rl.resetIn || 60)
    }, 429, corsHeaders);
  }

  let body;
  try { body = await request.json(); } catch {
    return jsonResp({ error: 'Invalid JSON body' }, 400, corsHeaders);
  }

  const cap = requireCaptcha(env, body);
  if (cap) return jsonResp(cap, 400, corsHeaders);

  const email = (body?.email || '').trim().toLowerCase();
  const password = body?.password || '';
  const nickname = (body?.nickname || '').trim();

  if (!email || !password) {
    return jsonResp({ error: '邮箱和密码不能为空' }, 400, corsHeaders);
  }

  if (!/^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{1,64}$/.test(email)) {
    return jsonResp({ error: '邮箱格式不正确' }, 400, corsHeaders);
  }

  // 昵称校验：2-20 字，仅允许中英文/数字/下划线/空格/连字符
  if (!nickname) {
    return jsonResp({ error: '昵称不能为空' }, 400, corsHeaders);
  }
  if (nickname.length < 2 || nickname.length > 20) {
    return jsonResp({ error: '昵称长度需为 2-20 个字符' }, 400, corsHeaders);
  }
  if (!/^[一-龥a-zA-Z0-9_ \-]+$/.test(nickname)) {
    return jsonResp({ error: '昵称仅支持中英文、数字、下划线、空格和连字符' }, 400, corsHeaders);
  }

  const rl_email = await checkRateLimit(request, env, 'reg_email', email);
  if (!rl_email.allowed) {
    return jsonResp({ error: '注册过于频繁，请稍后再试' }, 429, corsHeaders);
  }

  // 统一邮箱守卫：gh_block_rules 快照（支持后台增删 / observe 模式）+ 静态种子兜底
  const guard = await assertEmailAllowed(request, env, email);
  if (!guard.allowed) {
    return jsonResp({ error: guard.error }, 400, corsHeaders);
  }

  // Register via Supabase Auth REST API
  const authRes = await fetch(`${env.SUPABASE_URL}/auth/v1/signup`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: env.SUPABASE_ANON_KEY,
    },
    body: JSON.stringify({ email, password, data: { nickname, display_name: nickname, full_name: nickname }, redirect_to: 'https://host.goose.gs.cn/login.html', ...captchaMeta(body) }),
  });
  const authData = await authRes.json();

  // Confirm email 关闭时，重复邮箱直接是 422 user_already_exists。
  // 统一成同一句可行动的中文，别把 "User already registered" 或笼统的
  // 「注册失败」丢给前端。
  if (!authRes.ok) {
    if (hasDuplicateEmailError(authData)) {
      return jsonResp({ error: duplicateEmailMessage(), code: 'EMAIL_ALREADY_REGISTERED' }, 409, corsHeaders);
    }
    // GoTrue 新版的真因常在 error_code（如 captcha_failed / weak_password），
    // 旧版才放 msg。只透传 msg 会把 422 变成前端一句笼统的「注册信息不符合要求」。
    return jsonResp({
      error: authData.msg || authData.message || authData.error || authData.error_code || '注册失败',
      error_code: typeof authData.error_code === 'string' ? authData.error_code
        : (typeof authData.code === 'string' ? authData.code : undefined),
    }, authRes.status, corsHeaders);
  }

  // Confirm email 开启时，已确认邮箱重复注册是「假成功」：HTTP 200、
  // identities 空数组、不发确认邮件、id 是随机 UUID。
  // 必须在这里拦掉，否则前端会显示「请查收验证邮件」而用户永远收不到，
  // 那个假 id 还会被写进 email-map.json。
  if (isObfuscatedSignup(authData)) {
    return jsonResp({ error: duplicateEmailMessage(), code: 'EMAIL_ALREADY_REGISTERED' }, 409, corsHeaders);
  }

  // 走到这里才是真用户：新注册，或「未确认邮箱」重发验证邮件（identities 非空）。
  if (authData.id) {
    const map = await fetchEmailMap(env);
    map[authData.id] = email;
    await saveEmailMap(env, map);
    await recordSignupIp(request, env, authData.id);
  }

  return jsonResp({ success: true }, 200, corsHeaders);
}
