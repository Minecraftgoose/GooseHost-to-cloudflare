// ===== 创建站点 =====

import { marked } from 'marked';
import { getUserId, isValidSlug } from '../utils/jwt.js';
import { checkRateLimit, getClientIP } from '../utils/rate-limit.js';
import { makeSupabase, storageUrl } from '../utils/supabase.js';
import { jsonResp } from '../utils/response.js';
import { getPublicBaseUrl } from '../utils/site-url.js';
import { QUOTA_COLUMNS, utf8Bytes } from '../utils/site-quota.js';
import { parseCreateCoins, planCreateQuota, applyCreateQuota } from '../utils/create-quota.js';
import { guardSiteContent, guardResponse } from '../utils/site-guard.js';
import { handleCreateProject } from './project.js';
import { readBody } from '../utils/guard.js';

export async function handleCreate(request, env, corsHeaders) {
  const userId = await getUserId(request, env);
  if (!userId) return jsonResp({ error: 'Unauthorized' }, 401, corsHeaders);

  const rl = await checkRateLimit(request, env, 'create');
  if (!rl.allowed) {
    const msg = rl.locked
      ? `操作过于频繁，请在 ${Math.ceil(rl.resetIn / 60)} 分钟后重试`
      : `请求过于频繁，请在 ${Math.ceil(rl.resetIn)} 秒后重试`;
    return jsonResp({ error: msg, retryAfter: Math.ceil(rl.resetIn) }, 429, corsHeaders);
  }

  const rlGlobal = await checkRateLimit(request, env, 'create_global', '__global__');
  if (!rlGlobal.allowed) {
    return jsonResp({ error: '系统繁忙，请稍后再试', retryAfter: Math.ceil(rlGlobal.resetIn) }, 503, corsHeaders);
  }

  const rlUser = await checkRateLimit(request, env, 'create_user', userId);
  if (!rlUser.allowed) {
    return jsonResp({ error: '建站过于频繁，请稍后再试', retryAfter: Math.ceil(rlUser.resetIn) }, 429, corsHeaders);
  }

  // project 站点走 base64 zip，上限与 zipB64Limit 的最大值一致；
  // 具体额度仍在 project.js 解码前按站点额度二次校验。
  const __b = await readBody(request, corsHeaders, { limit: 40 * 1024 * 1024 });
  if (__b.err) return __b.err;
  const body = __b.body;

  const buyCoins = parseCreateCoins(body);
  if (buyCoins < 0) return jsonResp({ error: '扩容鹅币数无效' }, 400, corsHeaders);

  const slugInput = (body?.slug || '').trim();
  const htmlInput = body?.html || '';
  const mdInput = body?.md || '';

  if (body?.type === 'project') {
    return await handleCreateProject(request, env, corsHeaders, body, userId);
  }

  const isMd = !!mdInput;
  const isMdPrefix = slugInput.startsWith('md/');
  const actualSlug = isMdPrefix ? slugInput.replace('md/', '') : slugInput;

  if (!isValidSlug(actualSlug)) {
    return jsonResp({ error: '站点名称无效（1-64字符，支持字母、数字、- _ . ~）' }, 400, corsHeaders);
  }

  const siteType = isMd ? 'md' : 'html';
  let html = htmlInput;
  if (isMd) html = marked.parse(mdInput);
  const storageContent = isMd ? mdInput : htmlInput;

  // 双层内容检测：必须放在建站记录 / 扣鹅币 / 写 Storage 之前，
  // 拒绝时不产生任何副作用，同名重试仍然干净。
  const scanFiles = isMd
    ? [{ name: 'index.md', text: mdInput }, { name: 'index.html', text: html }]
    : [{ name: 'index.html', text: htmlInput }];
  const verdict = await guardSiteContent(env, scanFiles, {
    slug: actualSlug, type: siteType, userId
  });
  if (verdict.blocked) return guardResponse(verdict, corsHeaders, jsonResp);

  const ip = getClientIP(request);

  try {
    const supabase = makeSupabase(env);

    const { data: existing } = await supabase
      .from('gh_site').select(QUOTA_COLUMNS)
      .eq('name', actualSlug).maybeSingle();
    if (existing && (existing.owner_id !== userId || existing.type !== siteType)) {
      return jsonResp({ error: '该站点名称已被占用' }, 409, corsHeaders);
    }

    const plan = await planCreateQuota({
      request, supabase, corsHeaders, existing,
      siteType, buyCoins, siteName: actualSlug
    });
    if (plan.err) return plan.err;

    const plannedQuota = plan.desired;
    if (!html || utf8Bytes(storageContent) > plannedQuota.totalBytes) {
      return jsonResp({ error: `内容无效或超过 ${plannedQuota.totalKb}KB` }, 400, corsHeaders);
    }

    let site = existing;
    let createdNow = false;
    if (!existing) {
      const { data, error } = await supabase.from('gh_site').insert({
        name: actualSlug,
        type: siteType,
        owner_id: userId,
        ip_address: ip
      }).select().single();
      if (error || !data) {
        return jsonResp({ error: error?.message || '创建站点失败' }, 500, corsHeaders);
      }
      site = data;
      createdNow = true;
    }

    const applied = await applyCreateQuota({
      env, supabase, corsHeaders, plan, userId, siteName: actualSlug
    });
    if (!applied.ok) {
      if (createdNow && !applied.keepSite) await supabase.from('gh_site').delete().eq('id', site.id);
      return applied.err;
    }

    const finalQuota = applied.quota;
    const purchaseDone = !!applied.purchase;
    if (utf8Bytes(storageContent) > finalQuota.totalBytes) {
      if (createdNow && !purchaseDone) await supabase.from('gh_site').delete().eq('id', site.id);
      return jsonResp({ error: `内容超过当前 ${finalQuota.totalKb}KB 额度` }, 400, corsHeaders);
    }

    const storagePath = isMd
      ? `md/${userId}/${actualSlug}/index.md`
      : `sites/${userId}/${actualSlug}/index.html`;

    const storageRes = await fetch(storageUrl(env, storagePath), {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        'Content-Type': isMd ? 'text/markdown; charset=utf-8' : 'text/html; charset=utf-8',
        'x-upsert': 'true'
      },
      body: storageContent,
    });

    if (!storageRes.ok) {
      if (createdNow && !purchaseDone) await supabase.from('gh_site').delete().eq('id', site.id);
      return jsonResp({
        error: purchaseDone ? '文件上传失败，额度已保留，请重试同名提交' : '文件上传失败，请稍后重试'
      }, 500, corsHeaders);
    }

    if (existing) {
      await supabase.from('gh_site')
        .update({ updated_at: new Date().toISOString() })
        .eq('id', existing.id);
    }

    return jsonResp({
      success: true,
      name: actualSlug,
      type: siteType,
      overwritten: !!existing,
      url: `${getPublicBaseUrl(env)}${isMd ? `/md/${actualSlug}` : `/s/${actualSlug}`}`,
      quotaTotalKb: finalQuota.totalKb,
      purchase: applied.purchase || null
    }, 200, corsHeaders);
  } catch (err) {
    return jsonResp({ error: err.message }, 500, corsHeaders);
  }
}
