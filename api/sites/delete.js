// ===== 删除站点 =====

import { isValidSlug } from '../utils/jwt.js';
import { makeSupabase } from '../utils/supabase.js';
import { jsonResp } from '../utils/response.js';
import { removeSiteFiles } from '../utils/storage-cleanup.js';
import { readBody } from '../utils/guard.js';
import { normalizeSlug } from '../utils/site-quota.js';
import { getRequestUid } from '../utils/request-context.js';
// 无 Worker 端缓存：删完库里立刻可读，不需要任何失效动作。

export async function handleDelete(request, env, corsHeaders) {
  const userId = getRequestUid(request);
  if (!userId) return jsonResp({ error: 'Unauthorized' }, 401, corsHeaders);


  const __b = await readBody(request, corsHeaders);
  if (__b.err) return __b.err;
  const body = __b.body;

  const slug = (body?.slug || '').trim();

  // 兼容历史数据：slug 可能带 md/ 前缀，统一剥离
  const actualSlug = normalizeSlug(slug);

  if (!isValidSlug(actualSlug)) {
    return jsonResp({ error: '站点名称无效' }, 400, corsHeaders);
  }

  try {
    const supabase = makeSupabase(env);

    // 查出完整记录：owner_id / name / type 用于反推存储路径，不信任请求体里的 slug
    const { data: site, error: fetchError } = await supabase
      .from('gh_site')
      .select('owner_id, name, type')
      .eq('name', actualSlug)
      .eq('owner_id', userId)
      .maybeSingle();

    if (fetchError || !site) {
      return jsonResp({ error: 'Site not found' }, 404, corsHeaders);
    }

    // ① 先删文件：失败就返回 500，保留 gh_site 让用户重试，不产生孤儿
    const rmErr = await removeSiteFiles(env, supabase, site);
    if (rmErr) {
      console.error('[delete] storage remove failed:', site.type, site.name, rmErr.message);
      return jsonResp({ error: '存储文件删除失败，请重试' }, 500, corsHeaders);
    }

    // ② 文件确认删干净，再删数据库记录
    const { error: delError } = await supabase
      .from('gh_site')
      .delete()
      .eq('name', site.name)
      .eq('owner_id', userId);

    if (delError) throw delError;

    return jsonResp({ success: true }, 200, corsHeaders);
  } catch (err) {
    return jsonResp({ error: err.message }, 500, corsHeaders);
  }
}
