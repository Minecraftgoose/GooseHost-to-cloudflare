// ===== 速率限制（统一版）=====
// 短窗口走 Workers Rate Limiting binding，长窗口走 Postgres 原子滑动窗口 RPC。
// 任何计数组件不可用一律拒绝（fail-closed），读接口不再享有静默放行特权。
// 传给数据库的 dim 是 SHA-256 摘要，不落明文 IP / 邮箱。

import { getClientIp } from './block-rules.js';
import { callRpc } from './rpc.js';

export const RATE_LIMIT = {
  rapid:  { limit: 10, windowSec: 10 },
  create: { limit: 2,  windowSec: 60, lockoutSec: 600 },
  reg_ip: { limit: 5,  windowSec: 3600 },
  update: { limit: 10, windowSec: 60 },
  normal: { limit: 100, windowSec: 60 },
  login:  { limit: 20, windowSec: 60 },
  forgot_ip:    { limit: 5,  windowSec: 3600 },
  forgot_email: { limit: 3,  windowSec: 3600 },
  reset:        { limit: 10, windowSec: 3600 },
  me_update:    { limit: 20, windowSec: 60 },
  delete_acct:  { limit: 3,  windowSec: 3600 },
  play_write:   { limit: 40, windowSec: 60 },
  play_comment: { limit: 20, windowSec: 60 },
  token_manage: { limit: 10, windowSec: 60 },
  coin_checkin: { limit: 5,  windowSec: 60 },
  coin_purchase: { limit: 5, windowSec: 60 },
  create_global: { limit: 10, windowSec: 60 },
  create_user:   { limit: 8,  windowSec: 3600 },
  reg_email:     { limit: 3,  windowSec: 3600 },
  ai_chat:       { limit: 10, windowSec: 60 },
  ai_image:      { limit: 10, windowSec: 60 },
  ai_search:     { limit: 20, windowSec: 60 },
  admin_write:   { limit: 20, windowSec: 60 },
  admin_read:    { limit: 100, windowSec: 60 },
  proj_write:    { limit: 10, windowSec: 60 },
  site_read:        { limit: 120, windowSec: 60 },
  site_read_strict: { limit: 20,  windowSec: 60 },
  site_read_site:   { limit: 600, windowSec: 60 },
};

const SHORT_BINDING = Object.freeze({
  rapid:        'RL_10_10',
  update:       'RL_10_60',
  token_manage: 'RL_10_60',
  normal:       'RL_100_60',
  login:        'RL_20_60',
  me_update:    'RL_20_60',
  play_comment: 'RL_20_60',
  play_write:   'RL_40_60',
  ai_chat:      'RL_10_60',
  ai_image:     'RL_10_60',
  ai_search:    'RL_20_60',
  admin_write:  'RL_20_60',
  admin_read:   'RL_100_60',
  proj_write:   'RL_10_60',
  site_read:        'RL_120_60',
  site_read_strict: 'RL_20_60',
  site_read_site:   'RL_600_60',
});

const LONG_ACTIONS = new Set([
  'reg_ip', 'reg_email', 'create', 'create_global', 'create_user',
  'forgot_ip', 'forgot_email', 'reset', 'delete_acct',
]);

/** 无 IP 时返回空串，不再制造所有无头请求共用的 'unknown' 维度。 */
function getClientIP(request) {
  return getClientIp(request) || '';
}

async function hashDim(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 40);
}

/** 闸门链上的限流 RPC 挂在所有写接口的关键路径上，超时必须比业务 RPC 短得多。 */
function rateRpcTimeoutMs(env) {
  const n = Number(env?.RATE_LIMIT_RPC_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.max(n, 300), 8000) : 2500;
}

async function checkBySql(env, action, dim, cfg) {
  const hashed = await hashDim(`${action}:${dim}`);
  const data = await callRpc(env, 'admin_rate_check', {
    p_action: action,
    p_dim: hashed,
    p_limit: cfg.limit,
    p_window_sec: cfg.windowSec,
    p_lockout_sec: cfg.lockoutSec || 0,
  }, { timeoutMs: rateRpcTimeoutMs(env) });
  if (!data || typeof data.allowed !== 'boolean') throw new Error('admin_rate_check 返回格式异常');
  return {
    allowed: data.allowed,
    resetIn: Number(data.resetIn) || cfg.windowSec,
    locked: !!data.locked,
    count: Number(data.count) || 0,
    source: 'sql',
  };
}

async function checkByBinding(env, action, bindingName, dim, cfg) {
  const binding = env?.[bindingName];
  if (!binding || typeof binding.limit !== 'function') return null;
  const r = await binding.limit({ key: `${action}:${dim}` });
  if (!r || typeof r.success !== 'boolean') throw new Error(`${bindingName} 返回格式异常`);
  return r.success
    ? { allowed: true, resetIn: 0, locked: false, source: 'binding' }
    : { allowed: false, resetIn: cfg.windowSec, locked: false, source: 'binding' };
}

/** 组件异常时统一收敛：不允许任何请求因限流挂掉而畅通。 */
function failClosed(action, cfg, reason) {
  console.error('[rate-limit] 计数组件不可用，拒绝请求', { action, reason });
  return { allowed: false, resetIn: cfg.windowSec, degraded: true, source: 'fail-closed' };
}

export async function checkRateLimit(request, env, action = 'normal', keyExtra = null) {
  const cfg = RATE_LIMIT[action] || RATE_LIMIT.normal;
  // 没有可判定维度时明确拒绝：绝不把「取不到 IP」合并成一个共享桶，
  // 也绝不静默放行——两者都会让限流形同虚设。
  if (!keyExtra && !getClientIP(request)) {
    return failClosed(action, cfg, '缺少 CF-Connecting-IP，无法判定限流维度');
  }
  const dim = keyExtra ? String(keyExtra).trim().toLowerCase() : getClientIP(request);
  const bindingName = SHORT_BINDING[action];

  if (LONG_ACTIONS.has(action)) {
    try {
      return await checkBySql(env, action, dim, cfg);
    } catch (err) {
      return failClosed(action, cfg, err?.message || String(err));
    }
  }

  if (bindingName) {
    try {
      const r = await checkByBinding(env, action, bindingName, dim, cfg);
      if (r) return r;
      console.warn('[rate-limit] binding 未绑定，降级到 SQL', { action, bindingName });
    } catch (err) {
      console.warn('[rate-limit] binding 调用失败，降级到 SQL', { action, bindingName, reason: err?.message || String(err) });
    }
  }

  try {
    const r = await checkBySql(env, action, dim, cfg);
    return { ...r, source: 'sql-fallback', degraded: true };
  } catch (err) {
    return failClosed(action, cfg, err?.message || String(err));
  }
}

export { getClientIP };
