// ===== 应急熔断判定 =====
// 由 EMERGENCY_LOCKDOWN 控制，命中时只保留读请求、管理员后台与认证必需入口。

const AUTH_PATHS = new Set([
    '/api/login', '/api/refresh', '/api/forgot-password', '/api/reset-password',
    '/auth/login', '/auth/refresh', '/auth/signup',
]);

/**
 * @returns {boolean} 本次请求是否应在熔断期间被拒绝
 */
export function shouldBlockDuringLockdown(env, method, pathname, pathParts) {
    const flag = String(env?.EMERGENCY_LOCKDOWN || '').trim().toLowerCase();
    if (flag !== 'on' && flag !== '1' && flag !== 'true') return false;

    if (method === 'GET' || method === 'HEAD') return false;
    if (pathParts[0] === 'api' && pathParts[1] === 'admin') return false;
    if (AUTH_PATHS.has(pathname)) return false;
    return true;
}
