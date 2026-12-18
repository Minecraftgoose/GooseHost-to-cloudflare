// ===== 当前用户信息=====

import { jsonResp } from '../utils/response.js';
import { checkRateLimit } from '../utils/rate-limit.js';
import { resolveApiKey, isApiKeyFormat } from '../utils/apikey.js';
import { makeSupabase } from '../utils/supabase.js';
import { adminRoleFor } from '../utils/jwt.js';
import { ensureProfile, publicProfile } from '../play/util.js';
import { readBody } from '../utils/guard.js';

function extractNickname(user) {
  if (!user) return '';
  const meta = user.user_metadata || user.raw_user_meta_data || {};
  const nick = meta && meta.nickname;
  return (typeof nick === 'string') ? nick.trim() : '';
}

function bearerToken(request) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  return auth.substring(7).trim();
}

function cleanText(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max);
}

function validAvatarUrl(v) {
  if (!v) return true;
  if (v.length > 500) return false;
  return /^https?:\/\/[^\s"']+$/i.test(v);
}

/**
 * 用 API Key 时无法通过 Supabase 的 /auth/v1/user 拿资料
 * （那个接口只认会话 JWT），这里改用 service role 按 userId 反查。
 */
async function meByApiKey(userId, env) {
  try {
    const supabase = makeSupabase(env);
    const { data } = await supabase.auth.admin.getUserById(userId);
    const user = data?.user;
    if (!user) return null;
    return {
      id: user.id,
      email: user.email,
      nickname: extractNickname(user),
      authType: 'api_key',
      adminRole: adminRoleFor(userId, env)
    };
  } catch {
    return null;
  }
}

export async function readProfile(env, userId) {
  const supabase = makeSupabase(env);
  await ensureProfile(env, userId);
  const { data } = await supabase
    .from('gh_play_profile')
    .select('id, nickname, avatar_url, bio, frame_id, post_count, follower_count, following_count, created_at')
    .eq('id', userId)
    .maybeSingle();
  return publicProfile(data) || { id: userId, nickname: '', avatar_url: '', bio: '' };
}

export async function updateProfile(env, userId, patch) {
  const supabase = makeSupabase(env);
  await ensureProfile(env, userId);
  const { data, error } = await supabase
    .from('gh_play_profile')
    .update(patch)
    .eq('id', userId)
    .select()
    .single();
  if (error) throw error;
  if (Object.prototype.hasOwnProperty.call(patch, 'nickname')) {
    try {
      await supabase.auth.admin.updateUserById(userId, { user_metadata: {
        nickname: patch.nickname,
        display_name: patch.nickname,
        full_name: patch.nickname
      } });
    } catch { /* 元数据同步失败不回滚资料 */ }
  }
  return publicProfile(data);
}

export function parseProfilePatch(body) {
  const patch = {};
  const has = k => Object.prototype.hasOwnProperty.call(body || {}, k);

  if (has('nickname')) {
    const nickname = cleanText(body.nickname, 20);
    if (!nickname) return { error: '昵称不能为空' };
    if (nickname.length < 2 || nickname.length > 20) return { error: '昵称长度需为 2-20 个字符' };
    if (!/^[一-龥a-zA-Z0-9_ \-]+$/.test(nickname)) return { error: '昵称仅支持中英文、数字、下划线、空格和连字符' };
    patch.nickname = nickname;
  }
  if (has('avatar_url')) {
    const avatar = cleanText(body.avatar_url, 500);
    if (!validAvatarUrl(avatar)) return { error: '头像需为合法的 http(s) 图片链接' };
    patch.avatar_url = avatar || null;
  }
  if (has('bio')) patch.bio = cleanText(body.bio, 200);
  if (!Object.keys(patch).length) return { error: '没有需要更新的内容' };
  return { patch };
}

// GET /api/me - 返回当前用户基本信息与资料
export async function handleGetMe(request, env, corsHeaders) {
  const token = bearerToken(request);
  if (!token) return jsonResp({ error: 'Unauthorized' }, 401, corsHeaders);

  let base;
  if (isApiKeyFormat(token)) {
    const rec = await resolveApiKey(token, env);
    if (!rec) return jsonResp({ error: 'Unauthorized' }, 401, corsHeaders);
    const info = await meByApiKey(rec.userId, env);
    if (!info) return jsonResp({ error: 'Unauthorized' }, 401, corsHeaders);
    base = info;
  } else {
    try {
      const res = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
        headers: {
          'apikey': env.SUPABASE_ANON_KEY || '',
          'Authorization': `Bearer ${token}`
        }
      });
      if (!res.ok) return jsonResp({ error: 'Unauthorized' }, 401, corsHeaders);
      const user = await res.json();
      base = {
        id: user.id,
        email: user.email,
        nickname: extractNickname(user),
        authType: 'session',
        adminRole: adminRoleFor(user.id, env)
      };
    } catch {
      return jsonResp({ error: '服务器错误' }, 500, corsHeaders);
    }
  }

  try {
    const profile = await readProfile(env, base.id);
    return jsonResp({
      ...base,
      nickname: profile.nickname || base.nickname,
      avatar_url: profile.avatar_url || '',
      bio: profile.bio || '',
      frame_id: profile.frame_id || null,
      profile
    }, 200, corsHeaders);
  } catch {
    return jsonResp({ error: '服务器错误' }, 500, corsHeaders);
  }
}

// PUT /api/me - 更新昵称 / 头像 URL / 简介
export async function handleUpdateMe(request, env, corsHeaders) {
  const token = bearerToken(request);
  if (!token) return jsonResp({ error: 'Unauthorized' }, 401, corsHeaders);

  // 改资料属于账号设置，只允许登录会话操作
  if (isApiKeyFormat(token)) {
    return jsonResp({ error: '修改账号信息需使用登录会话' }, 403, corsHeaders);
  }

  const rl = await checkRateLimit(request, env, 'me_update');
  if (!rl.allowed) {
    return jsonResp({ error: `操作过于频繁，请在 ${Math.ceil(rl.resetIn)} 秒后重试` }, 429, corsHeaders);
  }

  const __b = await readBody(request, corsHeaders);
  if (__b.err) return __b.err;
  const body = __b.body;

  const parsed = parseProfilePatch(body);
  if (parsed.error) return jsonResp({ error: parsed.error }, 400, corsHeaders);

  try {
    const res = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
      headers: {
        'apikey': env.SUPABASE_ANON_KEY || '',
        'Authorization': `Bearer ${token}`
      }
    });
    if (!res.ok) return jsonResp({ error: 'Unauthorized' }, 401, corsHeaders);
    const authUser = await res.json();

    const profile = await updateProfile(env, authUser.id, parsed.patch);
    return jsonResp({
      success: true,
      nickname: profile.nickname,
      avatar_url: profile.avatar_url || '',
      bio: profile.bio || '',
      frame_id: profile.frame_id || null,
      profile
    }, 200, corsHeaders);
  } catch {
    return jsonResp({ error: '服务器错误' }, 500, corsHeaders);
  }
}
