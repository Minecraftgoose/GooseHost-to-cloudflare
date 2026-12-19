// ===== JWT / 凭证工具 =====
//
// 性能：会话校验按 token 的 SHA-256 短时复用，避免每个请求都串行
// fetch /auth/v1/user —— 对一次简单 select 的接口，那次往返比业务查询本身还贵。
// 复用约束（默认 20s）：
//   · 仍是 Supabase 官方在线校验，用户被删除/封禁后最多 20s 生效，
//     不改成纯本地验签 —— 那样旧 token 会一直活到 exp，安全语义会退化；
//   · 缓存里只存 uid 与到期时间，不存 token 明文，key 是哈希；
//   · JWT_VERIFY_CACHE_TTL=0 可一键关闭缓存，回到「每请求严格在线校验」。
// 冷启动 / 跨实例只是多一次校验，不会像全量数据缓存那样造成不一致。

import { resolveApiKey, isApiKeyFormat } from './apikey.js';
import { bindRequestUser } from './request-context.js';

const VERIFY_CACHE_DEFAULT_MS = 20_000;
const VERIFY_CACHE_MAX = 4000;
const NEGATIVE_CACHE_MS = 5_000;      // 无效 token 的短 TTL 负缓存，防止洪水打 Auth
const AUTH_FETCH_TIMEOUT_MS = 4_000;  // /auth/v1/user 单次校验上限，挂起不得超过此值
const verifyCache = new Map();        // sha256(token) -> { sub, brief, until }；sub=null 为负缓存

function verifyTtl(env) {
  const raw = env?.JWT_VERIFY_CACHE_TTL;
  if (raw === undefined || raw === null || raw === '') return VERIFY_CACHE_DEFAULT_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 300_000) : VERIFY_CACHE_DEFAULT_MS;
}

function authTimeoutMs(env) {
  const n = Number(env?.AUTH_FETCH_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.max(n, 500), 30_000) : AUTH_FETCH_TIMEOUT_MS;
}

async function tokenHash(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function pruneVerifyCache(now) {
  if (verifyCache.size <= VERIFY_CACHE_MAX) return;
  for (const [k, v] of verifyCache) {
    if (v.until <= now) verifyCache.delete(k);
  }
  // 仍超上限（全是未过期）：丢掉最早的一批，避免无界增长
  if (verifyCache.size > VERIFY_CACHE_MAX) {
    let n = verifyCache.size - VERIFY_CACHE_MAX;
    for (const k of verifyCache.keys()) {
      verifyCache.delete(k);
      if (--n <= 0) break;
    }
  }
}

function decodeJWTPayload(token) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = '='.repeat((4 - (b64.length % 4)) % 4);
    const binary = atob(b64 + pad);
    return JSON.parse(new TextDecoder().decode(new Uint8Array([...binary].map(c => c.charCodeAt(0)))));
  } catch { return null; }
}

function bearerToken(request) {
  const header = request.headers.get('Authorization') || '';
  if (!header.startsWith('Bearer ')) return null;
  return header.substring(7).trim();
}

/** 本次请求是否使用 API Key 认证（而非登录会话 JWT） */
function isApiKeyRequest(request) {
  const t = bearerToken(request);
  return !!(t && isApiKeyFormat(t));
}

/**
 * 从请求中解析出用户 ID。
 *
 * 两条路径：
 *   · gooseh- 前缀 → 查 KV 里的 API Key（长期凭证，不参与 refresh 轮换，适合 CLI）
 *   · 其它         → 走 Supabase /auth/v1/user 校验会话 JWT
 *
 * 这样设计的好处：所有已存在的业务路由无需改动，
 * 只要它们调用 getUserId 就自动支持 API Key。
 */
async function getUserId(request, env) {
  const token = bearerToken(request);
  if (!token) return null;

  // ---- 路径 1：API Key ----
  if (isApiKeyFormat(token)) {
    const rec = await resolveApiKey(token, env);
    return rec ? rec.userId : null;
  }

  // ---- 路径 2：Supabase 会话 JWT（在线校验 + 短时结果复用） ----
  const supabaseUrl = (env.SUPABASE_URL || '').replace(/\/$/, '');
  if (!supabaseUrl) {
    console.error('[jwt] SUPABASE_URL 未配置，拒绝凭证校验');
    return null;
  }

  const ttl = verifyTtl(env);
  let key = null;
  if (ttl > 0) {
    try {
      key = await tokenHash(token);
      const hit = verifyCache.get(key);
      if (hit && Date.now() < hit.until) {
        if (hit.brief) bindRequestUser(request, hit.brief);
        return hit.sub;   // 命中负缓存时 sub 为 null，同样直接返回
      }
    } catch (e) { console.warn('[jwt] token 摘要不可用，本次不缓存:', e?.message || e); }
  }

  /** 失败统一写短 TTL 负缓存：一批无效 token 不会每个都真发一次请求。 */
  const deny = (reason) => {
    if (key) {
      verifyCache.set(key, { sub: null, until: Date.now() + NEGATIVE_CACHE_MS });
      pruneVerifyCache(Date.now());
    }
    console.warn('[jwt] 凭证校验失败', reason);
    return null;
  };

  try {
    const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: {
        'apikey': env.SUPABASE_ANON_KEY || '',
        'Authorization': `Bearer ${token}`
      },
      signal: AbortSignal.timeout(authTimeoutMs(env)),
    });
    if (!res.ok) {
      return deny('HTTP ' + res.status);
    }
    const user = await res.json();
    const sub = user.id || null;
    if (!sub) return deny('响应缺少 id');
    const brief = {
      id: sub,
      email: user.email || '',
      nickname: (() => {
        const meta = user.user_metadata || user.raw_user_meta_data || {};
        return typeof meta?.nickname === 'string' ? meta.nickname.trim() : '';
      })(),
    };
    bindRequestUser(request, brief);
    if (key && ttl > 0) {
      const now = Date.now();
      verifyCache.set(key, { sub, brief, until: now + ttl });
      pruneVerifyCache(now);
    }
    return sub;
  } catch (e) {
    return deny(e?.message || String(e));
  }
}

/* ===== 管理员角色 =====
 *
 * 两种角色，都靠环境变量里的 UID 白名单判定（与现有 ADMIN_USER_IDS 同一套）：
 *   · write    可写管理员 —— ADMIN_USER_IDS，原有行为完全不变
 *   · readonly 只读管理员 —— ADMIN_READONLY_USER_IDS，新增
 *
 * 只读管理员能进后台看所有数据，但任何写操作都会被拒绝（主闸门在 api/index.js
 * 的管理员路由段统一拦，handler 只读请求上下文）。
 *
 * 为什么用「只读列表优先」：万一同一个 UID 被误填进两个列表，取权限更小的那个
 * 更安全 —— 配置失误只会导致管理员临时失去写权限（删掉即可恢复，可逆），
 * 反过来则会静默授予本不该有的写权限。
 */
function idList(env, key) {
  return String(env?.[key] || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

/** 同步纯函数：给已解析出的 UID 判定角色，零网络开销 */
function adminRoleFor(userId, env) {
  if (!userId) return null;
  // 只读优先，理由见上
  if (idList(env, 'ADMIN_READONLY_USER_IDS').includes(userId)) return 'readonly';
  if (idList(env, 'ADMIN_USER_IDS').includes(userId)) return 'write';
  return null;
}

/** 一次会话解析出角色；GET 请求走 20s 校验缓存，几乎零成本 */
async function getAdminRole(request, env) {
  return adminRoleFor(await getUserId(request, env), env);
}

/** 任意管理员（含只读）—— 所有只读接口继续用它，语义向后兼容 */
async function isAdmin(request, env) {
  return (await getAdminRole(request, env)) !== null;
}

/** 仅可写管理员 —— 写操作专用 */
async function isWriteAdmin(request, env) {
  return (await getAdminRole(request, env)) === 'write';
}

function isValidSlug(slug) {
  return slug?.length >= 1 && slug.length <= 64 && /^[a-zA-Z0-9_\-.~]+$/.test(slug);
}

export { decodeJWTPayload, getUserId, isAdmin, isWriteAdmin, getAdminRole, adminRoleFor, isValidSlug, isApiKeyRequest, bearerToken };
