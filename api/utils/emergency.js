// ===== 应急熔断判定 =====
// 由 EMERGENCY_LOCKDOWN 控制，命中时只保留读请求、管理员后台与登录必需入口。
//
// 默认拒绝所有非 GET/HEAD，所以后来新增的写入口会自动被关掉，不用跟着改名单。
// 白名单只放「熔断期间必须还能用」的入口：登录、令牌刷新、找回密码、重置密码。
// 管理员后台同样不豁免写操作，熔断期间后台只读。

const AUTH_PATHS = new Set([
    '/api/forgot-password', '/api/reset-password',
    '/auth/login', '/auth/refresh',
]);

/**
 * @returns {boolean} 本次请求是否应在熔断期间被拒绝
 */
export function shouldBlockDuringLockdown(env, method, pathname) {
    const flag = String(env?.EMERGENCY_LOCKDOWN || '').trim().toLowerCase();
    if (flag !== 'on' && flag !== '1' && flag !== 'true') return false;

    if (method === 'GET' || method === 'HEAD') return false;
    if (AUTH_PATHS.has(pathname.replace(/\/+$/, '') || '/')) return false;
    return true;
}
