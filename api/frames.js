// ===== 头像框：款式目录、鹅币购买、佩戴、后台定价 =====
// 款式全部存在 gh_avatar_frame 表里，后台增删改价即生效，不需要再跑 SQL。
// 扣币与发货由 frame_purchase 函数在单个事务里完成，Worker 不自己算余额。

import { getUserId, isApiKeyRequest, getAdminRole } from './utils/jwt.js';
import { checkRateLimit } from './utils/rate-limit.js';
import { makeSupabase } from './utils/supabase.js';
import { jsonResp } from './utils/response.js';
import { ensureProfile } from './play/util.js';
import { callCoinRpc } from './coins.js';
import { safeUserBriefs, withUserBriefs, searchableUserText, memoryPagination } from './utils/admin-data.js';

const FRAME_FIELDS = 'id, name, description, tag, price, image_url, thumb_url, inner_ratio, enabled, sort, created_at, updated_at';

function sessionUid(request, env, corsHeaders) {
  if (isApiKeyRequest(request)) {
    return { err: jsonResp({ error: '头像框操作需使用登录会话' }, 403, corsHeaders) };
  }
  return getUserId(request, env).then(uid =>
    uid ? { uid } : { err: jsonResp({ error: 'Unauthorized' }, 401, corsHeaders) }
  );
}

/** 只允许站内绝对路径或 http(s) 外链，挡掉 javascript: / 协议相对地址 */
function safeFrameUrl(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return null;
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  if (/^https?:\/\/[^\s"'<>]+$/i.test(s)) return s;
  return undefined;   // 非法
}

function cleanText(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max);
}

/** 校验后台提交；返回 {row} 或 {error} */
function parseFrameRow(body, forCreate) {
  const id = cleanText(body?.id, 32).toLowerCase();
  if (!id || !/^[a-z0-9_-]{1,32}$/.test(id)) return { error: 'ID 只能是 1-32 位小写字母、数字、- 或 _' };
  const name = cleanText(body?.name, 40);
  if (!name) return { error: '名称不能为空' };

  const price = Number(body?.price);
  if (!Number.isInteger(price) || price < 0 || price > 999999) return { error: '价格须为 0-999999 的整数' };

  const inner = Number(body?.inner_ratio ?? body?.innerRatio ?? 0.75);
  if (!Number.isFinite(inner) || inner < 0.3 || inner > 0.95) return { error: '内圈比例须在 0.30-0.95 之间' };

  const imageUrl = safeFrameUrl(body?.image_url ?? body?.imageUrl);
  const thumbUrl = safeFrameUrl(body?.thumb_url ?? body?.thumbUrl);
  if (imageUrl === undefined || !imageUrl) return { error: '原图地址无效（用 /站内路径 或 https 外链）' };
  if (thumbUrl === undefined || !thumbUrl) return { error: '缩略图地址无效' };

  const sort = Number(body?.sort ?? 0);
  const row = {
    id,
    name,
    description: cleanText(body?.description, 200),
    tag: cleanText(body?.tag, 20) || '常规',
    price,
    image_url: imageUrl,
    thumb_url: thumbUrl,
    inner_ratio: Number(inner.toFixed(3)),
    enabled: body?.enabled === undefined ? true : !!body.enabled,
    sort: Number.isInteger(sort) ? sort : 0,
    updated_at: new Date().toISOString(),
  };
  if (forCreate) row.created_at = new Date().toISOString();
  return { row };
}

function publicFrame(f) {
  return {
    id: f.id, name: f.name, description: f.description || '', tag: f.tag || '常规',
    price: Number(f.price) || 0,
    image_url: f.image_url, thumb_url: f.thumb_url,
    inner_ratio: Number(f.inner_ratio) || 0.75,
    enabled: f.enabled !== false, sort: Number(f.sort) || 0,
  };
}

// GET /api/frames — 公开：全部款式（广场要给「已购买但后台下架」的框也能画出来）
export async function handleFramesPublic(request, env, corsHeaders) {
  try {
    const supabase = makeSupabase(env);
    const { data, error } = await supabase
      .from('gh_avatar_frame').select(FRAME_FIELDS)
      .order('sort', { ascending: true }).order('id', { ascending: true });
    if (error) throw error;
    return jsonResp({ frames: (data || []).map(publicFrame) }, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}

// GET /api/frames/mine — 登录：款式 + 已拥有 + 佩戴中 + 余额
export async function handleFramesMine(request, env, corsHeaders) {
  const auth = await sessionUid(request, env, corsHeaders);
  if (auth.err) return auth.err;
  try {
    const supabase = makeSupabase(env);
    const [{ data: frames, error }, { data: owned }, { data: profile }, { data: acc }] = await Promise.all([
      supabase.from('gh_avatar_frame').select(FRAME_FIELDS)
        .order('sort', { ascending: true }).order('id', { ascending: true }),
      supabase.from('gh_user_frame').select('frame_id').eq('user_id', auth.uid),
      supabase.from('gh_play_profile').select('frame_id').eq('id', auth.uid).maybeSingle(),
      supabase.from('gh_coin_account').select('balance').eq('user_id', auth.uid).maybeSingle(),
    ]);
    if (error) throw error;
    const ownedIds = (owned || []).map(r => r.frame_id);
    const list = (frames || [])
      .filter(f => f.enabled !== false || ownedIds.includes(f.id))
      .map(publicFrame);
    return jsonResp({
      frames: list,
      owned: ownedIds,
      equipped: profile?.frame_id || null,
      balance: acc?.balance ?? 0,
    }, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}

// POST /api/frames/purchase — 鹅币购买
export async function handleFramePurchase(request, env, corsHeaders) {
  const auth = await sessionUid(request, env, corsHeaders);
  if (auth.err) return auth.err;
  const rl = await checkRateLimit(request, env, 'coin_purchase');
  if (!rl.allowed) return jsonResp({ error: '操作过于频繁，请稍后再试' }, 429, corsHeaders);
  let body;
  try { body = await request.json(); } catch {
    return jsonResp({ error: '请求体无效' }, 400, corsHeaders);
  }
  const frameId = cleanText(body?.frame_id ?? body?.frameId, 32).toLowerCase();
  if (!frameId) return jsonResp({ error: '缺少款式 ID' }, 400, corsHeaders);
  try {
    const r = await callCoinRpc(env, 'frame_purchase', { p_uid: auth.uid, p_frame_id: frameId });
    if (r?.error) {
      return jsonResp({ error: r.error, need: r.need, price: r.price, balance: r.balance }, 400, corsHeaders);
    }
    return jsonResp(r, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}

// POST /api/frames/equip — 佩戴 / 卸下（传空字符串即卸下）
export async function handleFrameEquip(request, env, corsHeaders) {
  const auth = await sessionUid(request, env, corsHeaders);
  if (auth.err) return auth.err;
  const rl = await checkRateLimit(request, env, 'me_update');
  if (!rl.allowed) return jsonResp({ error: '操作过于频繁，请稍后再试' }, 429, corsHeaders);
  let body;
  try { body = await request.json(); } catch {
    return jsonResp({ error: '请求体无效' }, 400, corsHeaders);
  }
  const frameId = cleanText(body?.frame_id ?? body?.frameId, 32).toLowerCase();
  try {
    await ensureProfile(env, auth.uid);
    const r = await callCoinRpc(env, 'frame_equip', {
      p_uid: auth.uid, p_frame_id: frameId || null,
    });
    if (r?.error) return jsonResp({ error: r.error }, 400, corsHeaders);
    return jsonResp(r, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}

// GET /api/admin/frames — 后台：全部款式（含停用）与销量
export async function handleAdminFrames(request, env, corsHeaders) {
  const role = await getAdminRole(request, env);
  if (!role) return jsonResp({ error: 'Forbidden' }, 403, corsHeaders);
  try {
    const supabase = makeSupabase(env);
    const { data, error } = await supabase
      .from('gh_avatar_frame').select(FRAME_FIELDS)
      .order('sort', { ascending: true }).order('id', { ascending: true });
    if (error) throw error;
    const { data: sold } = await supabase.from('gh_user_frame').select('frame_id');
    const counts = {};
    (sold || []).forEach(r => { counts[r.frame_id] = (counts[r.frame_id] || 0) + 1; });
    return jsonResp({
      frames: (data || []).map(f => ({ ...publicFrame(f), sold: counts[f.id] || 0,
        created_at: f.created_at, updated_at: f.updated_at })),
    }, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}

// GET /api/admin/frames/owners — 后台：谁买了哪款、实付多少、是否佩戴中
export async function handleAdminFrameOwners(request, env, corsHeaders) {
  const role = await getAdminRole(request, env);
  if (!role) return jsonResp({ error: 'Forbidden' }, 403, corsHeaders);
  try {
    const supabase = makeSupabase(env);
    const sp = new URL(request.url).searchParams;
    const q = String(sp.get('q') || '').trim().toLowerCase().slice(0, 100);
    const frameId = String(sp.get('frame_id') || '').trim().toLowerCase().slice(0, 32);
    const page = Math.max(1, Number.parseInt(sp.get('page'), 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(sp.get('limit'), 10) || 25));

    let oq = supabase.from('gh_user_frame')
      .select('user_id, frame_id, owned_at')
      .order('owned_at', { ascending: false }).limit(1000);
    if (frameId) oq = oq.eq('frame_id', frameId);

    const [ownedRes, framesRes, profilesRes, buysRes] = await Promise.all([
      oq,
      supabase.from('gh_avatar_frame').select('id, name, price, thumb_url, enabled'),
      supabase.from('gh_play_profile').select('id, frame_id'),
      supabase.from('gh_coin_ledger').select('user_id, delta, detail, created_at')
        .eq('sku', 'avatar_frame').order('created_at', { ascending: false }).limit(1000),
    ]);
    if (ownedRes.error) throw ownedRes.error;

    const fmap = new Map((framesRes.data || []).map(f => [f.id, f]));
    const equipped = new Map((profilesRes.data || [])
      .filter(p => p.frame_id).map(p => [String(p.id), p.frame_id]));
    const buys = new Map();
    (buysRes.data || []).forEach(b => {
      const fid = b.detail && (b.detail.frame_id || b.detail.frameId);
      if (!fid) return;
      const k = String(b.user_id) + '|' + String(fid);
      if (!buys.has(k)) buys.set(k, b);
    });

    const all = ownedRes.data || [];
    const briefs = await safeUserBriefs(supabase, all.map(r => r.user_id));
    let list = withUserBriefs(all, briefs).map(o => {
      const f = fmap.get(o.frame_id) || {};
      const buy = buys.get(String(o.user_id) + '|' + String(o.frame_id));
      return {
        user_id: o.user_id,
        user_email: o.user_email || '',
        user_name: o.user_name || '',
        frame_id: o.frame_id,
        frame_name: f.name || o.frame_id,
        thumb_url: f.thumb_url || '',
        price: buy ? -Number(buy.delta) : (f.price ?? null),
        paid_at: buy?.created_at || null,
        owned_at: o.owned_at,
        equipped: equipped.get(String(o.user_id)) === o.frame_id,
        frame_enabled: f.enabled !== false,
      };
    });
    if (q) list = list.filter(r => searchableUserText(r).includes(q));
    const paged = memoryPagination(list, page, limit, all.length >= 1000);
    return jsonResp({
      records: paged.rows,
      frames: (framesRes.data || []).map(f => ({ id: f.id, name: f.name })),
      users: Object.fromEntries([...briefs].map(([k, v]) => [k, { email: v.email || '', name: v.name || '' }])),
      pagination: paged.pagination,
      meta: { truncated: paged.truncated },
    }, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}

// POST /api/admin/frames — 新增 / 编辑款式（含改价）
export async function handleAdminFrameSave(request, env, corsHeaders) {
  const role = await getAdminRole(request, env);
  if (role !== 'write') return jsonResp({ error: '仅可写管理员可修改头像框' }, 403, corsHeaders);
  let body;
  try { body = await request.json(); } catch {
    return jsonResp({ error: '请求体无效' }, 400, corsHeaders);
  }
  const parsed = parseFrameRow(body, false);
  if (parsed.error) return jsonResp({ error: parsed.error }, 400, corsHeaders);
  try {
    const supabase = makeSupabase(env);
    const { error } = await supabase
      .from('gh_avatar_frame').upsert(parsed.row, { onConflict: 'id' });
    if (error) throw error;
    return jsonResp({ success: true, frame: parsed.row }, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}

// POST /api/admin/frames/delete — 删除（有人买过就只准下架，不删）
export async function handleAdminFrameDelete(request, env, corsHeaders) {
  const role = await getAdminRole(request, env);
  if (role !== 'write') return jsonResp({ error: '仅可写管理员可删除头像框' }, 403, corsHeaders);
  let body;
  try { body = await request.json(); } catch {
    return jsonResp({ error: '请求体无效' }, 400, corsHeaders);
  }
  const id = cleanText(body?.id, 32).toLowerCase();
  if (!id) return jsonResp({ error: '缺少款式 ID' }, 400, corsHeaders);
  try {
    const supabase = makeSupabase(env);
    const { count, error: cErr } = await supabase
      .from('gh_user_frame').select('frame_id', { count: 'exact', head: true }).eq('frame_id', id);
    if (cErr) throw cErr;
    if (count) return jsonResp({ error: `已有 ${count} 人拥有这款，改为「下架」而不是删除` }, 400, corsHeaders);
    const { error } = await supabase.from('gh_avatar_frame').delete().eq('id', id);
    if (error) throw error;
    return jsonResp({ success: true }, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}
