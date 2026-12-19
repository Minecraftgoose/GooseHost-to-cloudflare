// ===== 注册来源 IP 记录 =====
//
// Supabase Auth 不保存注册 IP，gh_rate_events / gh_block_hits 里的 dim、actor
// 都是 SHA-256 摘要，不可逆。gh_site.ip_address 只记录「建站」时的 IP，
// 未建站或站已删的用户就查不到了。
//
// 因此在注册成功的那一刻，把 CF-Connecting-IP 按 uid 写一份明文到
// RATE_LIMIT_KV（与封锁快照同一个 namespace，不需要新增 binding）。
// 一个 uid 一个 key，并发注册不会互相覆盖；写入失败只记日志，不影响注册。

import { getClientIp, parseIp } from './block-rules.js';

const PREFIX = 'gh:signup:ip:';

/** 注册成功后调用；永远不抛错。 */
export async function recordSignupIp(request, env, uid) {
  const id = String(uid || '').trim();
  const ip = getClientIp(request);
  if (!id || !parseIp(ip)) return false;
  const kv = env?.RATE_LIMIT_KV;
  if (!kv || typeof kv.put !== 'function') return false;
  try {
    await kv.put(PREFIX + id, JSON.stringify({ ip, at: new Date().toISOString() }));
    return true;
  } catch (err) {
    console.error('[signup-ip] 记录失败:', err?.message || err);
    return false;
  }
}

/** @returns {Promise<Map<string,string>>} uid → IP */
export async function readSignupIps(env, uids) {
  const out = new Map();
  const kv = env?.RATE_LIMIT_KV;
  if (!kv || typeof kv.get !== 'function') return out;
  await Promise.all([...new Set(uids)].map(async (uid) => {
    try {
      const raw = await kv.get(PREFIX + uid, 'json');
      const ip = typeof raw === 'string' ? raw : raw?.ip;
      if (ip && parseIp(ip)) out.set(uid, ip);
    } catch (err) {
      console.error('[signup-ip] 读取失败:', uid, err?.message || err);
    }
  }));
  return out;
}

/** 用户删除后清理，避免 KV 里留一堆失效键。永远不抛错。 */
export async function forgetSignupIps(env, uids) {
  const kv = env?.RATE_LIMIT_KV;
  if (!kv || typeof kv.delete !== 'function') return;
  await Promise.all([...new Set(uids)].map(async (uid) => {
    try { await kv.delete(PREFIX + uid); } catch (e) {
    console.warn('[signup-ip] 来源 IP 记录清理失败（不影响删除结果）:', e?.message || e);
  }
  }));
}
