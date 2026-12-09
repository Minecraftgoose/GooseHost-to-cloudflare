// ===== Supabase 重复注册识别 =====
//
// 官方行为（supabase.com/docs/reference/javascript/auth-signup）：
//   "Be aware that if a user account exists in the system you may get back
//    an error message that attempts to hide this information from the user."
//
// 项目开启 Confirm email 时，对一个「已确认的已注册邮箱」再次调
// POST /auth/v1/signup，Supabase 不会报错，而是回 HTTP 200 + 一个混淆过的
// 假 user 对象：id 是随机 UUID、identities 为空数组、role 为空字符串，
// 既不创建账号、也不发确认邮件。这是防邮箱枚举（email enumeration）设计，
// 不是 bug。Supabase 官方 issue 里 maintainer 也明确说过：
//   "We return a sanitized user so as not to expose user information."
//
// 后果：只看「200 + 有 id」就报注册成功，用户会一直等一封永远不会来的邮件；
// 更糟的是那个随机假 id 会被写进 email-map.json，污染 uid→邮箱 映射。
//
// 两种配置都要覆盖：
//   · Confirm email 开 → 200 + identities: [] 的假 user（本文件主要处理）
//   · Confirm email 关 → 422 user_already_exists / "User already registered"
//
// 未确认邮箱重复注册是另一回事：identities 非空、会重发确认邮件，
// 属于正常成功，不能误判。

// 恒用中性文案：不确认这个邮箱到底注册过没有，保留 Supabase 原本刻意
// 设计的防邮箱枚举（email enumeration）保护。
// 两种人都能被正确引导：已注册的知道去登录/找回，未注册的知道去查收邮件；
// 但外部拿邮箱列表来试探时，拿不到「是 / 否」的确定答案。
export const DUPLICATE_EMAIL_MESSAGE =
  '若该邮箱已注册，请直接登录或使用「忘记密码」重置；若尚未注册，请查收验证邮件';

export function duplicateEmailMessage() {
  return DUPLICATE_EMAIL_MESSAGE;
}

/** GoTrue 直接回 REST 时 user 是扁平的；supabase-js 风格会包一层 { user }。 */
function userOf(authData) {
  if (!authData || typeof authData !== 'object') return null;
  if (authData.user && typeof authData.user === 'object') return authData.user;
  return authData;
}

/** 非 2xx 响应里是否明确说了「邮箱已注册」。 */
export function hasDuplicateEmailError(authData) {
  if (!authData || typeof authData !== 'object') return false;
  const code = String(authData.error_code || authData.code || '').toLowerCase();
  if (code === 'user_already_exists' || code === 'email_exists' || code === 'user_exists') return true;
  const raw = [authData.msg, authData.message, authData.error, authData.error_description]
    .filter(x => typeof x === 'string').join(' ');
  return /user already registered|already registered|already been registered|email.*already (?:in use|exists)|邮箱.*已(?:注册|存在)/i.test(raw);
}

/**
 * 200 响应是否为「已确认邮箱重复注册」的混淆假 user。
 * 只认明确的空 identities；拿不准时一律按正常成功处理，避免误杀新用户。
 */
export function isObfuscatedSignup(authData) {
  if (!authData || typeof authData !== 'object') return false;
  // 真注册且 autoconfirm：会带 session/token，绝不能判成重复
  if (authData.access_token || authData.refresh_token || authData.session) return false;

  const u = userOf(authData);
  if (!u || typeof u !== 'object') return false;

  if (Array.isArray(u.identities)) {
    return u.identities.length === 0;
  }
  // 个别 GoTrue 版本不回 identities：假 user 的 role 是空串，且没有
  // confirmation_sent_at（真新用户会带确认邮件发送时间）。
  if (u.role === '' && !u.confirmation_sent_at && !u.email_confirmed_at) {
    return true;
  }
  return false;
}
