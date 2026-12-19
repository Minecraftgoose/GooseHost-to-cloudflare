// ===== 用户注册 =====

import { jsonResp } from '../utils/response.js';
import { assertEmailAllowed } from './email-guard.js';
import { requireRateLimit } from '../utils/guard.js';
import {
  duplicateEmailMessage, hasDuplicateEmailError, isObfuscatedSignup,
} from '../utils/signup-guard.js';
import { recordSignupIp } from '../utils/signup-ip.js';
import { captchaMeta, requireCaptcha } from '../utils/captcha.js';
import { readBody } from '../utils/guard.js';
import { fetchWithTimeout } from '../utils/fetch-with-timeout.js';

export async function handleRegister(request, env, corsHeaders) {
  // Check per-IP registration limit (5 per hour)
  

  const __b = await readBody(request, corsHeaders);
  if (__b.err) return __b.err;
  const body = __b.body;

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

  const __limited = await requireRateLimit(request, env, 'reg_email', email, corsHeaders);
  if (__limited) return __limited;

  // 统一邮箱守卫：只认 gh_block_rules 快照（支持后台增删 / observe 模式），快照不可用即拒绝注册
  const guard = await assertEmailAllowed(request, env, email);
  if (!guard.allowed) {
    return jsonResp({ error: guard.error }, 400, corsHeaders);
  }

  // Register via Supabase Auth REST API
  const authRes = await fetchWithTimeout(`${env.SUPABASE_URL}/auth/v1/signup`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: env.SUPABASE_ANON_KEY,
    },
    body: JSON.stringify({ email, password, data: { nickname, display_name: nickname, full_name: nickname }, redirect_to: 'https://host.goose.gs.cn/login.html', ...captchaMeta(body) }),
  }, env);
  const authData = await authRes.json();

  // Confirm email 关闭时，重复邮箱直接是 422 user_already_exists。
  // 统一成同一句可行动的中文，别把 "User already registered" 或笼统的
  // 「注册失败」丢给前端。
  if (!authRes.ok) {
    if (hasDuplicateEmailError(authData)) {
      return jsonResp({ error: duplicateEmailMessage(), code: 'EMAIL_ALREADY_REGISTERED' }, 409, corsHeaders);
    }
    // GoTrue 新版的真因常在 error_code（如 captcha_failed / weak_password），
    // 较新的 GoTrue 把真因放在 error_code，较旧的放在 msg；只透传 msg 会变成笼统的
    return jsonResp({
      error: authData.msg || authData.message || authData.error || authData.error_code || '注册失败',
      error_code: typeof authData.error_code === 'string' ? authData.error_code
        : (typeof authData.code === 'string' ? authData.code : undefined),
    }, authRes.status, corsHeaders);
  }

  // Confirm email 开启时，已确认邮箱重复注册是「假成功」：HTTP 200、
  // identities 空数组、不发确认邮件、id 是随机 UUID。
  // 必须在这里拦掉，否则前端会显示「请查收验证邮件」而用户永远收不到，
  // 那个假 id 还会被当成真实新用户记录。
  if (isObfuscatedSignup(authData)) {
    return jsonResp({ error: duplicateEmailMessage(), code: 'EMAIL_ALREADY_REGISTERED' }, 409, corsHeaders);
  }

  // 走到这里才是真用户：新注册，或「未确认邮箱」重发验证邮件（identities 非空）。
  let warning = null;
  if (authData.id) {
    const recorded = await recordSignupIp(request, env, authData.id);
    if (!recorded) {
      // 不阻断注册，但把「后续删号联动封禁可能缺 IP」显式留在响应与日志里。
      console.warn('[register] 注册来源 IP 未记录，后续安全审计可能不完整', { uid: authData.id });
      warning = '注册来源 IP 记录失败，后续安全审计可能不完整';
    }
  }

  return jsonResp({ success: true, ...(warning ? { warning } : {}) }, 200, corsHeaders);
}
