// ===== 获取站点文件列表 =====
//
// 文件列表统一走 storage-cleanup.js 的数据库 RPC：一次查询拿全，
// 失败直接冒泡成 500，不把「查不到」伪装成「没有文件」。


import { jsonResp } from '../utils/response.js';
import { listAllFileItems } from '../utils/storage-cleanup.js';
import { quotaFor, normalizeSlug } from '../utils/site-quota.js';
import { loadOwnedSite } from '../utils/site-auth.js';
import { getRequestUid } from '../utils/request-context.js';

export async function handleSiteFiles(request, env, corsHeaders, slug) {
  const userId = getRequestUid(request);
  if (!userId) return jsonResp({ error: 'Unauthorized' }, 401, corsHeaders);

  const actualSlug = normalizeSlug(slug);

  try {
    const owned = await loadOwnedSite(env, corsHeaders, actualSlug, userId);
    if (owned.err) return owned.err;
    const { site } = owned;

    let files = [];
    if (site.type === 'project') {
      const prefix = `${site.owner_id}/${actualSlug}/`;
      const items = await listAllFileItems(env, 'projects', prefix);
      files = items.map(i => ({ name: i.path.slice(prefix.length), size: i.size }));
    } else {
      files = [{ name: site.type === 'md' ? 'index.md' : 'index.html', size: null }];
    }

    return jsonResp({ site, files, quota: quotaFor(site) }, 200, corsHeaders);
  } catch (err) {
    console.error('[site-files] failed:', actualSlug, err.message);
    return jsonResp({ error: err.message }, 500, corsHeaders);
  }
}
