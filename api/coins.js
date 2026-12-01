// ===== 鹅币：商品、签到、购买与流水 =====
// 发币与扣币都在数据库函数内完成，Worker 只传用户与参数。

import { getUserId, isApiKeyRequest, getAdminRole } from './utils/jwt.js';
import { checkRateLimit } from './utils/rate-limit.js';
import { makeSupabase } from './utils/supabase.js';
import { jsonResp } from './utils/response.js';
import { QUOTA_COLUMNS, quotaFor, pricingFrom, remainingCoins, previewQuota } from './utils/site-quota.js';

function todayCN() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
}

export async function callCoinRpc(env, fn, args) {
  const base = String(env?.SUPABASE_URL || '').replace(/\/$/, '');
  const key = env?.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!base || !key) throw new Error('缺少 Supabase 配置');
  const res = await fetch(`${base}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${key}`,
      'apikey': key,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`${fn} HTTP ${res.status}: ${detail.slice(0, 160)}`);
  }
  return await res.json();
}

async function sessionUid(request, env, corsHeaders) {
  if (isApiKeyRequest(request)) {
    return { err: jsonResp({ error: '鹅币操作需使用登录会话' }, 403, corsHeaders) };
  }
  const uid = await getUserId(request, env);
  if (!uid) return { err: jsonResp({ error: 'Unauthorized' }, 401, corsHeaders) };
  return { uid };
}

export async function loadPricing(supabase) {
  const { data, error } = await supabase
    .from('gh_coin_sku').select('config').eq('code', 'site_quota').maybeSingle();
  if (error) throw error;
  return pricingFrom(data?.config);
}

export async function handleCoinSkus(request, env, corsHeaders) {
  const { err } = await sessionUid(request, env, corsHeaders);
  if (err) return err;
  try {
    const supabase = makeSupabase(env);
    const { data, error } = await supabase
      .from('gh_coin_sku').select('code, title, subtitle, icon, enabled, sort, config')
      .order('sort', { ascending: true });
    if (error) throw error;
    return jsonResp({ skus: data || [] }, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}

export async function handleCoinAccount(request, env, corsHeaders) {
  const auth = await sessionUid(request, env, corsHeaders);
  if (auth.err) return auth.err;
  try {
    const supabase = makeSupabase(env);
    const { data: acc, error } = await supabase
      .from('gh_coin_account').select('balance, streak, last_checkin, updated_at')
      .eq('user_id', auth.uid).maybeSingle();
    if (error) throw error;
    const { data: rows } = await supabase
      .from('gh_coin_ledger')
      .select('id, sku, delta, reason, ref_date, site_name, detail, balance_after, created_at')
      .eq('user_id', auth.uid).order('created_at', { ascending: false }).limit(20);
    return jsonResp({
      balance: acc?.balance ?? 0,
      streak: acc?.streak ?? 0,
      lastCheckin: acc?.last_checkin ?? null,
      checkedInToday: acc?.last_checkin === todayCN(),
      today: todayCN(),
      ledger: rows || [],
    }, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}

export async function handleCoinCreateOptions(request, env, corsHeaders) {
  const auth = await sessionUid(request, env, corsHeaders);
  if (auth.err) return auth.err;
  try {
    const supabase = makeSupabase(env);
    const pricing = await loadPricing(supabase);
    const { data: acc } = await supabase
      .from('gh_coin_account').select('balance').eq('user_id', auth.uid).maybeSingle();
    const single = quotaFor({ type: 'html' });
    const project = quotaFor({ type: 'project' });
    return jsonResp({
      balance: acc?.balance ?? 0,
      pricing,
      quotas: { single, project },
      preview: {
        single: previewQuota(single, 1, pricing),
        project: previewQuota(project, 1, pricing)
      }
    }, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}

export async function handleCoinCheckin(request, env, corsHeaders) {
  const auth = await sessionUid(request, env, corsHeaders);
  if (auth.err) return auth.err;
  const rl = await checkRateLimit(request, env, 'coin_checkin');
  if (!rl.allowed) {
    return jsonResp({ error: '操作过于频繁，请稍后再试' }, 429, corsHeaders);
  }
  try {
    const r = await callCoinRpc(env, 'coin_checkin', { p_uid: auth.uid, p_day: todayCN() });
    if (r?.error) return jsonResp({ error: r.error }, 400, corsHeaders);
    return jsonResp(r, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}

export async function handleCoinQuota(request, env, corsHeaders, slug) {
  const auth = await sessionUid(request, env, corsHeaders);
  if (auth.err) return auth.err;
  const name = String(slug || '').replace(/^md\//, '');
  if (!name) return jsonResp({ error: '缺少站点名称' }, 400, corsHeaders);
  try {
    const supabase = makeSupabase(env);
    const { data: site, error } = await supabase
      .from('gh_site').select(QUOTA_COLUMNS).eq('name', name).maybeSingle();
    if (error) throw error;
    if (!site) return jsonResp({ error: '站点不存在' }, 404, corsHeaders);
    if (site.owner_id !== auth.uid) return jsonResp({ error: 'Forbidden' }, 403, corsHeaders);

    const quota = quotaFor(site);
    const pricing = await loadPricing(supabase);
    const maxCoins = remainingCoins(quota, pricing);
    return jsonResp({
      site: name,
      type: site.type,
      quota,
      pricing,
      maxCoins,
      preview: previewQuota(quota, 1, pricing),
    }, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}

export async function handleCoinPurchase(request, env, corsHeaders) {
  const auth = await sessionUid(request, env, corsHeaders);
  if (auth.err) return auth.err;
  const rl = await checkRateLimit(request, env, 'coin_purchase');
  if (!rl.allowed) {
    return jsonResp({ error: '操作过于频繁，请稍后再试' }, 429, corsHeaders);
  }
  let body;
  try { body = await request.json(); } catch {
    return jsonResp({ error: '请求体无效' }, 400, corsHeaders);
  }
  const site = String(body?.site || '').replace(/^md\//, '').trim();
  const coins = Number(body?.coins ?? body?.add_mb);
  if (body?.sku && body.sku !== 'site_quota') {
    return jsonResp({ error: '该商品暂未上架' }, 400, corsHeaders);
  }
  if (!site || !Number.isInteger(coins)) {
    return jsonResp({ error: '参数无效' }, 400, corsHeaders);
  }
  try {
    const r = await callCoinRpc(env, 'coin_purchase', {
      p_uid: auth.uid, p_site: site, p_add_mb: coins,
    });
    if (r?.error) return jsonResp({ error: r.error, need: r.need, price: r.price, balance: r.balance }, 400, corsHeaders);
    return jsonResp(r, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}

export async function handleAdminCoins(request, env, corsHeaders) {
  const role = await getAdminRole(request, env);
  if (!role) return jsonResp({ error: 'Forbidden' }, 403, corsHeaders);
  try {
    const supabase = makeSupabase(env);
    const uid = new URL(request.url).searchParams.get('user_id');
    let q = supabase.from('gh_coin_ledger')
      .select('id, user_id, sku, delta, reason, ref_date, site_name, detail, balance_after, created_at')
      .order('created_at', { ascending: false }).limit(100);
    if (uid) q = q.eq('user_id', uid);
    const { data, error } = await q;
    if (error) throw error;
    return jsonResp({ ledger: data || [] }, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}

export async function handleAdminCoinAdjust(request, env, corsHeaders) {
  const role = await getAdminRole(request, env);
  if (role !== 'write') return jsonResp({ error: '仅可写管理员可调账' }, 403, corsHeaders);
  let body;
  try { body = await request.json(); } catch {
    return jsonResp({ error: '请求体无效' }, 400, corsHeaders);
  }
  const uid = String(body?.user_id || '').trim();
  const delta = Number(body?.delta);
  if (!uid || !Number.isInteger(delta) || delta === 0) {
    return jsonResp({ error: '参数无效' }, 400, corsHeaders);
  }
  try {
    const r = await callCoinRpc(env, 'coin_adjust', {
      p_uid: uid, p_delta: delta, p_note: String(body?.note || ''),
    });
    if (r?.error) return jsonResp({ error: r.error }, 400, corsHeaders);
    return jsonResp(r, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}

export async function handleAdminCoinConfig(request, env, corsHeaders) {
  const role = await getAdminRole(request, env);
  if (role !== 'write') return jsonResp({ error: '仅可写管理员可调定价' }, 403, corsHeaders);
  let body;
  try { body = await request.json(); } catch {
    return jsonResp({ error: '请求体无效' }, 400, corsHeaders);
  }
  const kb = Number(body?.kb_per_coin);
  if (!Number.isInteger(kb) || kb < 1) {
    return jsonResp({ error: '每币额度须为正整数' }, 400, corsHeaders);
  }
  try {
    const r = await callCoinRpc(env, 'coin_set_price', { p_kb: kb });
    if (r?.error) return jsonResp({ error: r.error }, 400, corsHeaders);
    return jsonResp(r, 200, corsHeaders);
  } catch (e) {
    return jsonResp({ error: e.message }, 500, corsHeaders);
  }
}
