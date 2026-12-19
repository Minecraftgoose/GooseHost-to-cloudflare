// ===== API Key 工具 =====
// 只存哈希，明文仅在创建成功那一次响应里出现。
// 存储结构（API_KEYS_KV）：
//   key:<sha256hex>        → { id, userId, name, masked, createdAt, lastUsedAt }
//   kid:<keyId>            → "<sha256hex>"
//   ukey:<userId>:<keyId>  → summary（单条索引，避免读改写整包互相覆盖）
// 兼容历史数据：user:<userId> 数组索引仍会被读取，用于迁移与批量吊销兜底。

const PREFIX = 'gooseh-';
const RANDOM_BYTES = 24;
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MAX_KEYS_PER_USER = 20;
const LASTUSED_THROTTLE = 5 * 60 * 1000;
const UKEY = 'ukey:';

function kvOk(env) {
  return !!(env && env.API_KEYS_KV && typeof env.API_KEYS_KV.get === 'function');
}

function ukeyPrefix(userId) { return UKEY + userId + ':'; }

export function generateApiKey() {
  const bytes = new Uint8Array(RANDOM_BYTES);
  crypto.getRandomValues(bytes);
  let num = 0n;
  for (const b of bytes) num = (num << 8n) | BigInt(b);
  let out = '';
  while (num > 0n) {
    out = BASE58[Number(num % 58n)] + out;
    num = num / 58n;
  }
  while (out.length < 33) out = BASE58[0] + out;
  return PREFIX + out;
}

export function isApiKeyFormat(token) {
  return typeof token === 'string' &&
    token.startsWith(PREFIX) &&
    token.length > PREFIX.length + 8;
}

export async function hashKey(plain) {
  const data = new TextEncoder().encode(plain);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}

export function maskKey(plain) {
  if (!isApiKeyFormat(plain)) return '••••';
  const body = plain.slice(PREFIX.length);
  return PREFIX + body.slice(0, 8) + '…' + body.slice(-4);
}

function view(k) {
  return {
    id: k.id, name: k.name, masked: k.masked,
    createdAt: k.createdAt, lastUsedAt: k.lastUsedAt || null,
  };
}

/** 列出某用户的所有 Key：新索引 + 旧数组索引去重合并。
 *  索引读取失败一律抛错：调用方（创建 Key / 列举 / 批量吊销）必须明确失败，
 *  绝不能把「查不到」当成「0 把」，否则会绕过 20 把上限。 */
export async function listUserKeys(userId, env) {
  if (!kvOk(env)) throw new Error('API Key 服务未配置');
  const kv = env.API_KEYS_KV;
  const byId = new Map();
  try {
    const { keys = [] } = await kv.list({ prefix: ukeyPrefix(userId) });
    const rows = await Promise.all(keys.map(k => kv.get(k.name, 'json')));
    for (const row of rows) if (row && row.id) byId.set(String(row.id), row);
  } catch (err) {
    console.error('[apikey] 索引读取失败:', err?.message || err);
    throw new Error('API Key 索引暂不可用，请稍后重试');
  }
  try {
    const legacy = (await kv.get(`user:${userId}`, 'json')) || [];
    for (const row of Array.isArray(legacy) ? legacy : []) {
      if (row && row.id && !byId.has(String(row.id))) byId.set(String(row.id), row);
    }
  } catch (e) { console.warn('[apikey] 历史数组索引读取失败（按不存在处理）:', e?.message || e); }
  return [...byId.values()].map(view);
}

export async function resolveApiKey(plain, env) {
  if (!kvOk(env) || !isApiKeyFormat(plain)) return null;
  let hash;
  try { hash = await hashKey(plain); } catch { return null; }
  let rec;
  try { rec = await env.API_KEYS_KV.get(`key:${hash}`, 'json'); } catch { return null; }
  if (!rec || !rec.userId) return null;

  try {
    const now = Date.now();
    if (now - (rec.lastUsedAt || 0) > LASTUSED_THROTTLE) {
      const patch = { lastUsedAt: now };
      await env.API_KEYS_KV.put(`key:${hash}`, JSON.stringify({ ...rec, ...patch }));
      const idxKey = ukeyPrefix(rec.userId) + rec.id;
      const row = await env.API_KEYS_KV.get(idxKey, 'json');
      if (row) await env.API_KEYS_KV.put(idxKey, JSON.stringify({ ...row, ...patch }));
    }
  } catch (e) { console.warn('[apikey] lastUsedAt 回写失败（不影响鉴权）:', e?.message || e); }
  return rec;
}

export async function createUserKey(userId, name, env) {
  if (!kvOk(env)) return { ok: false, status: 503, error: 'API Key 服务未配置，请联系管理员' };
  let existing;
  try {
    existing = await listUserKeys(userId, env);
  } catch (err) {
    // 读不到上限就绝不创建新 Key（fail-closed）
    return { ok: false, status: 503, error: err.message };
  }
  if (existing.length >= MAX_KEYS_PER_USER) {
    return { ok: false, status: 400, error: `每个账号最多创建 ${MAX_KEYS_PER_USER} 个 API Key` };
  }

  const plain = generateApiKey();
  const hash = await hashKey(plain);
  const now = Date.now();
  const id = (crypto.randomUUID && crypto.randomUUID()) || (String(now) + Math.random().toString(36).slice(2));
  const summary = { id, name: name || '未命名', masked: maskKey(plain), createdAt: now, lastUsedAt: null };

  try {
    await env.API_KEYS_KV.put(`key:${hash}`, JSON.stringify({ ...summary, userId }));
    await env.API_KEYS_KV.put(`kid:${id}`, hash);
    await env.API_KEYS_KV.put(ukeyPrefix(userId) + id, JSON.stringify(summary));
  } catch {
    return { ok: false, status: 500, error: '写入失败，请重试' };
  }
  return { ok: true, plain, record: summary };
}

export async function revokeUserKey(userId, keyId, env) {
  if (!kvOk(env)) return { ok: false, status: 503, error: 'API Key 服务未配置' };
  const kv = env.API_KEYS_KV;
  const idxKey = ukeyPrefix(userId) + keyId;
  try {
    const row = await kv.get(idxKey, 'json');
    const legacy = row ? null : ((await kv.get(`user:${userId}`, 'json')) || []).find(k => k.id === keyId);
    if (!row && !legacy) return { ok: false, status: 404, error: '未找到该 API Key' };
    const hash = await kv.get(`kid:${keyId}`, 'text');
    if (hash) {
      await kv.delete(`key:${hash}`);
      await kv.delete(`kid:${keyId}`);
    }
    await kv.delete(idxKey);
    if (legacy) {
      const rest = ((await kv.get(`user:${userId}`, 'json')) || []).filter(k => k.id !== keyId);
      await kv.put(`user:${userId}`, JSON.stringify(rest));
    }
  } catch {
    return { ok: false, status: 500, error: '吊销失败，请重试' };
  }
  return { ok: true };
}

/** 封禁 / 删除账号时吊销全部 Key；返回实际吊销条数。 */
export async function revokeAllUserKeys(userId, env) {
  if (!kvOk(env) || !userId) return 0;
  const kv = env.API_KEYS_KV;
  const ids = new Set();
  try {
    const { keys = [] } = await kv.list({ prefix: ukeyPrefix(userId) });
    for (const k of keys) ids.add(k.name.slice(ukeyPrefix(userId).length));
  } catch (err) {
    console.error('[apikey] 索引读取失败:', err?.message || err);
    return 0;
  }
  try {
    const legacy = (await kv.get(`user:${userId}`, 'json')) || [];
    for (const k of Array.isArray(legacy) ? legacy : []) if (k?.id) ids.add(String(k.id));
  } catch (e) { console.warn('[apikey] 历史数组索引读取失败（按不存在处理）:', e?.message || e); }

  let revoked = 0;
  for (const id of ids) {
    try {
      const hash = await kv.get(`kid:${id}`, 'text');
      if (hash) {
        await kv.delete(`key:${hash}`);
        await kv.delete(`kid:${id}`);
        revoked += 1;
      }
      await kv.delete(ukeyPrefix(userId) + id);
    } catch (err) {
      console.error('[apikey] 批量吊销单条失败:', err?.message || err);
    }
  }
  try { await kv.delete(`user:${userId}`); } catch (e) {
    console.warn('[apikey] 历史数组索引清理失败（主记录已失效）:', e?.message || e);
  }
  return revoked;
}

export { MAX_KEYS_PER_USER };
