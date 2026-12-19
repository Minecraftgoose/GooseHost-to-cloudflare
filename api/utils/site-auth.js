// ===== 站点归属校验（查记录 + 判 owner）=====
// 所有「按 slug 操作自己站点」的 handler 共用，避免各处重复一份
// select → maybeSingle → owner_id !== uid 的样板。

import { makeSupabase } from './supabase.js';
import { jsonResp } from './response.js';
import { QUOTA_COLUMNS } from './site-quota.js';

/** @returns {{err?:Response, site?:object, supabase?:object}} */
export async function loadOwnedSite(env, corsHeaders, slug, userId) {
  const supabase = makeSupabase(env);
  const { data: site, error } = await supabase
    .from('gh_site')
    .select(QUOTA_COLUMNS)
    .eq('name', slug)
    .maybeSingle();

  if (error || !site) return { err: jsonResp({ error: 'Site not found' }, 404, corsHeaders) };
  if (site.owner_id !== userId) return { err: jsonResp({ error: 'Forbidden' }, 403, corsHeaders) };
  return { site, supabase };
}
