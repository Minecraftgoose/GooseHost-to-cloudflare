// ===== 更新站点 =====

import { marked } from 'marked';
import { getUserId, isValidSlug } from '../utils/jwt.js';
import { checkRateLimit } from '../utils/rate-limit.js';
import { makeSupabase, storageUrl } from '../utils/supabase.js';
import { jsonResp } from '../utils/response.js';
import { QUOTA_COLUMNS, quotaFor, utf8Bytes } from '../utils/site-quota.js';
import { guardSiteContent, guardResponse } from '../utils/site-guard.js';

export async function handleUpdate(request, env, corsHeaders) {
  const userId = await getUserId(request, env);
  if (!userId) return jsonResp({ error: 'Unauthorized' }, 401, corsHeaders);

  await checkRateLimit(request, env, 'update');

  let body;
  try { body = await request.json(); } catch {
    return jsonResp({ error: 'Invalid JSON body' }, 400, corsHeaders);
  }

  const slug = (body?.slug || '').trim();
  const htmlInput = body?.html || '';
  const mdInput = body?.md || '';

  // 兼容旧格式：slug 带 md/ 前缀时剥掉
  const actualSlug = slug.startsWith('md/') ? slug.replace('md/', '') : slug;

  if (!isValidSlug(actualSlug)) {
    return jsonResp({ error: '站点名称无效' }, 400, corsHeaders);
  }

  try {
    const supabase = makeSupabase(env);

    const { data: site, error: siteError } = await supabase
      .from('gh_site')
      .select(QUOTA_COLUMNS)
      .eq('name', actualSlug)
      .maybeSingle();

    if (siteError || !site) {
      return jsonResp({ error: 'Site not found' }, 404, corsHeaders);
    }

    if (site.owner_id !== userId) {
      return jsonResp({ error: 'Forbidden' }, 403, corsHeaders);
    }

    const isMd = site.type === 'md';
    let html = htmlInput;
    let storageContent = htmlInput;
    let contentType = 'text/html; charset=utf-8';

    if (isMd) {
      html = marked.parse(mdInput);
      storageContent = mdInput;
      contentType = 'text/markdown; charset=utf-8';
    }

    const scanFiles = isMd
      ? [{ name: 'index.md', text: mdInput }, { name: 'index.html', text: html }]
      : [{ name: 'index.html', text: htmlInput }];
    const verdict = await guardSiteContent(env, scanFiles, {
      slug: actualSlug, type: site.type, userId
    });
    if (verdict.blocked) return guardResponse(verdict, corsHeaders, jsonResp);

    const quota = quotaFor(site);
    const content = isMd ? mdInput : htmlInput;
    if (utf8Bytes(content) > quota.totalBytes) {
      return jsonResp({ error: `内容超过 ${quota.totalKb}KB` }, 400, corsHeaders);
    }

    // 更新文件 - Markdown 用 md/<owner>/，HTML 用 sites/
    const storagePath = isMd
      ? `md/${site.owner_id}/${actualSlug}/index.md`
      : `sites/${userId}/${actualSlug}/index.html`;

    const storageRes = await fetch(storageUrl(env, storagePath), {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        'Content-Type': contentType,
        'x-upsert': 'true'
      },
      body: storageContent,
    });

    if (!storageRes.ok) {
      return jsonResp({ error: '文件上传失败' }, 500, corsHeaders);
    }

    return jsonResp({ success: true }, 200, corsHeaders);
  } catch (err) {
    return jsonResp({ error: err.message }, 500, corsHeaders);
  }
}
