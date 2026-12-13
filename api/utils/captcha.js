// ===== 人机验证 token 透传 =====
//
// GoTrue 开启 captcha protection 后，从请求体的
// gotrue_meta_security.captcha_token 取 token，自己去 provider 那边校验。
// 本项目注册 / 登录都走 Worker 代理，所以必须把前端拿到的 token 原样带过去，
// 否则开启保护后所有请求都会拿到 "no captcha_token found"。

/** 只接受单行、合理长度的字符串，避免把异常内容转给 Auth 服务。 */
export function captchaToken(body) {
  const t = typeof body?.captchaToken === 'string' ? body.captchaToken.trim() : '';
  return t && t.length <= 4096 && !/[\x00-\x1f\x7f]/.test(t) ? t : '';
}

/** 展开到发往 GoTrue 的 JSON body 里；无 token 时不加字段。 */
export function captchaMeta(body) {
  const t = captchaToken(body);
  return t ? { gotrue_meta_security: { captcha_token: t } } : {};
}

/** 站点启用了验证但没带 token 时，先给一句能行动的中文，不必绕一圈 GoTrue。 */
export function requireCaptcha(env, body) {
  if (!String(env?.HCAPTCHA_SITE_KEY || '').trim()) return null;
  return captchaToken(body) ? null : { error: '请先完成人机验证' };
}
