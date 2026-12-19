// ===== 更新站点 =====

import { marked } from 'marked';
import { isValidSlug } from '../utils/jwt.js';
import { storageUrl } from '../utils/supabase.js';
import { jsonResp } from '../utils/response.js';
import { quotaFor, utf8Bytes, normalizeSlug } from '../utils/site-quota.js';
import { loadOwnedSite } from '../utils/site-auth.js';
import { guardSiteContent, guardResponse } from '../utils/site-guard.js';
import { readBody } from '../utils/guard.js';
import { getRequestUid } from '../utils/request-context.js';
import { fetchWithTimeout } from '../utils/fetch-with-timeout.js';

export async function handleUpdate(request, env, corsHeaders) {
  const userId = getRequestUid(request);
  if (!userId) return jsonResp({ error: 'Unauthorized' }, 401, corsHeaders);


  const __b = await readBody(request, corsHeaders);
  if (__b.err) return __b.err;
  const body = __b.body;

  const slug = (body?.slug || '').trim();
  const htmlInput = body?.html || '';
  const mdInput = body?.md || '';

  const actualSlug = normalizeSlug(slug);

  if (!isValidSlug(actualSlug)) {
    return jsonResp({ error: '站点名称无效' }, 400, corsHeaders);
  }

  try {
    const owned = await loadOwnedSite(env, corsHeaders, actualSlug, userId);
    if (owned.err) return owned.err;
    const { site, supabase } = owned;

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

    const storageRes = await fetchWithTimeout(storageUrl(env, storagePath), {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        'Content-Type': contentType,
        'x-upsert': 'true'
      },
      body: storageContent,
    }, env);

    if (!storageRes.ok) {
      return jsonResp({ error: '文件上传失败' }, 500, corsHeaders);
    }

    return jsonResp({ success: true }, 200, corsHeaders);
  } catch (err) {
    return jsonResp({ error: err.message }, 500, corsHeaders);
  }
}
