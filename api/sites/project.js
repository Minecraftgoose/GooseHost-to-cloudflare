// ===== 多文件站点=====

import { unzipSync } from 'fflate';
import { isValidSlug } from '../utils/jwt.js';
import { makeSupabase, storageUrl } from '../utils/supabase.js';
import { jsonResp, makeResponse } from '../utils/response.js';
import { getPublicBaseUrl } from '../utils/site-url.js';
import { getClientIP } from '../utils/rate-limit.js';
import { runInBackground } from '../utils/request-context.js';
import { notFound } from './serve.js';
import { QUOTA_COLUMNS, zipB64Limit, MAX_PROJECT_FILES, normalizeSlug } from '../utils/site-quota.js';
import { parseCreateCoins, planCreateQuota, applyCreateQuota } from '../utils/create-quota.js';
import { listAllFileItems, removePaths } from '../utils/storage-cleanup.js';
import { guardSiteContent, guardResponse, textFilesFromProject } from '../utils/site-guard.js';
import { callRpc } from '../utils/rpc.js';
import { inspectZip } from '../utils/zip.js';
import { ALLOWED_EXTS, MIME, isSafePath, extOf } from '../utils/project-common.js';
import { fetchWithTimeout } from '../utils/fetch-with-timeout.js';

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function handleCreateProject(request, env, corsHeaders, body, userId) {
  const slugInput = normalizeSlug(body?.slug);
  if (!isValidSlug(slugInput)) {
    return jsonResp({ error: '站点名称无效（1-64字符，支持字母、数字、- _ . ~）' }, 400, corsHeaders);
  }
  const buyCoins = parseCreateCoins(body);
  if (buyCoins < 0) return jsonResp({ error: '扩容鹅币数无效' }, 400, corsHeaders);

  const zipB64 = String(body?.zip || '');
  if (!zipB64) return jsonResp({ error: '缺少 zip 数据' }, 400, corsHeaders);

  // 可回滚状态放在 try 外：异常路径同样要清理，不能只靠各分支手写回滚。
  // 否则一次未捕获异常（如漏 import 的 ReferenceError）会留下「有站点记录、0 文件」的脏站点。
  let supabase = null;
  let site = null;
  let createdNow = false;
  let purchaseDone = false;
  let uploaded = [];

  try {
    supabase = makeSupabase(env);
    const { data: existing } = await supabase.from('gh_site')
      .select(QUOTA_COLUMNS).eq('name', slugInput).maybeSingle();
    if (existing && (existing.owner_id !== userId || existing.type !== 'project')) {
      return jsonResp({ error: '该站点名称已被占用' }, 409, corsHeaders);
    }

    const plan = await planCreateQuota({
      request, supabase, corsHeaders, existing,
      siteType: 'project', buyCoins, siteName: slugInput
    });
    if (plan.err) return plan.err;

    const plannedQuota = plan.desired;
    let finalQuota = plannedQuota;
    let purchaseResult = null;

    // 解码前：base64 字符数直接对照额度，不先分配任何字节数组。
    if (zipB64.length > zipB64Limit(plannedQuota)) {
      return jsonResp({ error: `压缩包过大（超过 ${plannedQuota.totalKb}KB 额度）` }, 400, corsHeaders);
    }
    let zipData;
    try { zipData = b64ToBytes(zipB64); }
    catch { return jsonResp({ error: 'zip 数据解码失败' }, 400, corsHeaders); }

    // 解压前：只读中央目录做文件数 / 路径 / 类型 / 声明总大小校验。
    let manifest;
    try { manifest = inspectZip(zipData); }
    catch (e) { return jsonResp({ error: e.message }, 400, corsHeaders); }

    const checked = [];
    let declaredTotal = 0;
    let hasIndex = false;
    for (const it of manifest) {
      if (it.name.endsWith('/') || it.size === 0) continue;
      if (!isSafePath(it.name)) return jsonResp({ error: `非法路径: ${it.name}` }, 400, corsHeaders);
      const ext = extOf(it.name);
      if (!ALLOWED_EXTS.has(ext)) {
        return jsonResp({ error: `不允许的文件类型: ${it.name}（仅支持代码/文本文件）` }, 400, corsHeaders);
      }
      if (checked.length >= MAX_PROJECT_FILES) {
        return jsonResp({ error: `文件数量超过 ${MAX_PROJECT_FILES} 个` }, 400, corsHeaders);
      }
      declaredTotal += it.size;
      if (declaredTotal > plannedQuota.totalBytes) {
        return jsonResp({ error: `解压后总大小超过 ${plannedQuota.totalKb}KB` }, 400, corsHeaders);
      }
      if (it.name === 'index.html' || it.name === 'index.md') hasIndex = true;
      checked.push(it.name);
    }
    if (!checked.length) return jsonResp({ error: '压缩包为空' }, 400, corsHeaders);
    if (!hasIndex) {
      return jsonResp({ error: '压缩包内需要有 index.html 或 index.md 作为入口' }, 400, corsHeaders);
    }

    let files;
    try { files = unzipSync(zipData); }
    catch { return jsonResp({ error: 'zip 解压失败，请确认是有效的 zip 文件' }, 400, corsHeaders); }

    // 实际解压结果二次核对，防止中央目录声明值被伪造。
    const toUpload = [];
    let total = 0;
    for (const path of checked) {
      const data = files[path];
      if (!(data instanceof Uint8Array)) {
        return jsonResp({ error: 'zip 内容与目录不一致' }, 400, corsHeaders);
      }
      total += data.length;
      if (total > plannedQuota.totalBytes) {
        return jsonResp({ error: `解压后总大小超过 ${plannedQuota.totalKb}KB` }, 400, corsHeaders);
      }
      toUpload.push([path, data]);
    }

    // 双层内容检测：zip 内所有文本文件一起判，二进制/wasm 跳过。
    // 放在建站记录 / 扣鹅币 / 逐文件上传之前，拒绝时零副作用。
    const verdict = await guardSiteContent(env, textFilesFromProject(toUpload), {
      slug: slugInput, type: 'project', userId
    });
    if (verdict.blocked) return guardResponse(verdict, corsHeaders, jsonResp);

    const overwrite = !!existing;
    const prefix = `${userId}/${slugInput}/`;
    let oldItems = [];
    if (overwrite) {
      // 覆盖更新必须先拿到旧文件清单，否则无法计算差集：
      // 拿不到就中止，不能「只上传新文件、把旧文件留在公网」还返回成功。
      // 此处尚未建站 / 扣币 / 上传，中止零副作用。
      try {
        oldItems = await listAllFileItems(env, 'projects', prefix);
      } catch (err) {
        console.error('[project] 旧文件列表读取失败，中止覆盖:', err?.message);
        return jsonResp({ error: '旧文件清单读取失败，覆盖已中止，请稍后重试' }, 503, corsHeaders);
      }
    }

    site = existing;
    createdNow = !overwrite;
    if (!overwrite) {
      const ip = getClientIP(request);
      const { data: created, error: siteError } = await supabase.from('gh_site').insert({
        name: slugInput,
        type: 'project',
        owner_id: userId,
        ip_address: ip
      }).select().single();
      if (siteError || !created) {
        return jsonResp({ error: siteError?.message || '创建站点失败' }, 500, corsHeaders);
      }
      site = created;
    }

    const applied = await applyCreateQuota({
      env, supabase, corsHeaders, plan, userId, siteName: slugInput
    });
    if (!applied.ok) {
      if (createdNow && !applied.keepSite) await supabase.from('gh_site').delete().eq('id', site.id);
      return applied.err;
    }

    finalQuota = applied.quota;
    purchaseDone = !!applied.purchase;
    purchaseResult = applied.purchase || null;
    if (zipData.length > zipB64Limit(finalQuota) || total > finalQuota.totalBytes) {
      if (createdNow && !purchaseDone) await supabase.from('gh_site').delete().eq('id', site.id);
      return jsonResp({ error: `内容超过当前 ${finalQuota.totalKb}KB 额度` }, 400, corsHeaders);
    }

    for (const [path, data] of toUpload) {
      const storagePath = `projects/${userId}/${slugInput}/${path}`;
      const res = await fetchWithTimeout(storageUrl(env, storagePath), {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          'Content-Type': MIME[path.split('.').pop().toLowerCase()] || 'application/octet-stream',
          'x-upsert': 'true'
        },
        body: data,
      }, env);
      if (!res.ok) {
        let rollbackFailed = false;
        if (!overwrite) {
          const written = uploaded.map(u => `projects/${userId}/${slugInput}/${u}`);
          if (written.length) {
            // storage.remove 返回 { error } 而非抛错，旧写法只挂了空 Promise catch，实际什么也没兜住。
            try {
              const rb = await supabase.storage.from('projects').remove(written);
              if (rb?.error) throw new Error(rb.error.message || String(rb.error));
            } catch (e) {
              rollbackFailed = true;
              console.error('[project] 上传失败后的回滚清理也失败，可能留下孤儿文件:', e?.message || e);
            }
          }
          if (!purchaseDone) await supabase.from('gh_site').delete().eq('id', site.id);
        }
        return jsonResp({
          error: purchaseDone ? '文件上传失败，额度已保留，请重试同名提交' : '文件上传失败，请稍后重试',
          ...(rollbackFailed ? { warning: '部分已上传文件可能残留，请重试同名提交以覆盖' } : {}),
        }, 500, corsHeaders);
      }
      uploaded.push(path);
    }

    if (overwrite) {
      const keep = new Set(toUpload.map(([path]) => prefix + path));
      const stale = oldItems.map(i => i.path).filter(pth => !keep.has(pth));
      if (stale.length) {
        const cleanErr = await removePaths(supabase, 'projects', stale);
        if (cleanErr) {
          // 新文件已上传，但旧文件没清干净：明确失败，不更新 updated_at，
          // 让调用方重试同名提交。绝不能返回 success: true 把残留文件留在公网。
          console.error('[project] 旧文件清理失败，覆盖未完成:', cleanErr.message);
          return jsonResp({
            error: '新文件已上传，但旧文件清理失败，请重试同名提交',
            staleCount: stale.length,
          }, 503, corsHeaders);
        }
      }
      await supabase.from('gh_site')
        .update({ updated_at: new Date().toISOString() })
        .eq('id', existing.id);
    }

    return jsonResp({
      success: true,
      name: slugInput,
      type: 'project',
      overwritten: overwrite,
      url: `${getPublicBaseUrl(env)}/p/${slugInput}`,
      quotaTotalKb: finalQuota.totalKb,
      purchase: purchaseResult
    }, 200, corsHeaders);
  } catch (err) {
    console.error('[project] 建站异常，回滚已产生的副作用:', err?.message || err);
    const warnings = [];
    if (supabase) {
      if (uploaded.length) {
        try {
          const rb = await supabase.storage.from('projects')
            .remove(uploaded.map(u => `projects/${userId}/${slugInput}/${u}`));
          if (rb?.error) throw new Error(rb.error.message || String(rb.error));
        } catch (e) {
          warnings.push('部分已上传文件可能残留，请重试同名提交以覆盖');
          console.error('[project] 异常回滚清理失败:', e?.message || e);
        }
      }
      if (createdNow && !purchaseDone && site?.id) {
        try { await supabase.from('gh_site').delete().eq('id', site.id); }
        catch (e) { warnings.push('临时站点记录清理失败，请重试同名提交'); }
      }
    }
    return jsonResp({
      error: purchaseDone ? '建站失败，额度已保留，请重试同名提交' : '建站失败，请稍后重试',
      ...(warnings.length ? { warning: warnings.join('；') } : {}),
    }, 500, corsHeaders);
  }
}

// GET /p/:slug/:path
export async function handleServeProject(request, env, corsHeaders, slug, subPath) {
  const supabase = makeSupabase(env);
  const { data: site, error: siteError } = await supabase
    .from('gh_site')
    .select('owner_id, type')
    .eq('name', slug)
    .maybeSingle();

  if (siteError || !site || site.type !== 'project') {
    return notFound('站点不存在');
  }

  const url = new URL(request.url);
  const hasTrailingSlash = url.pathname.endsWith('/');
  const rawRel = (subPath || '').trim();
  let rel = rawRel || 'index.html';
  if (!isSafePath(rel)) {
    return notFound('页面不存在');
  }

  let candidates = [rel];
  if (rel.endsWith('/')) {
    candidates = [rel + 'index.html', rel + 'index.md'];
  } else if (!rel.includes('.')) {
    candidates = [rel, rel + '/index.html', rel + '/index.md'];
  }
  if (rel === 'index.html') candidates = ['index.html', 'index.md'];

  const anonHeaders = { Authorization: `Bearer ${env.SUPABASE_ANON_KEY}` };

  for (const cand of candidates) {
    const storagePath = `projects/${site.owner_id}/${slug}/${cand}`;
    const res = await fetchWithTimeout(storageUrl(env, storagePath), { headers: anonHeaders }, env);
    if (!res.ok) continue;

    // 命中目录首页且地址没有尾斜杠时先规范化，相对资源按目录解析
    const isDirIndex = cand === 'index.html' || cand === 'index.md'
      || cand.endsWith('/index.html') || cand.endsWith('/index.md');
    if (isDirIndex && !hasTrailingSlash && !rawRel.includes('.')) {
      return makeResponse(null, {
        status: 301,
        contentType: 'text/plain; charset=utf-8',
        cache: 'public, max-age=3600',
        headers: { 'Location': url.pathname + '/' + url.search }
      });
    }

    if (cand === 'index.html' || cand === 'index.md') {
      // 与页面内容无关的计数：放到响应之后，不计入 TTFB
      await runInBackground(request, () => callRpc(env, 'increment_visit', { p_name: slug }));
    }
    const dot = cand.lastIndexOf('.');
    const ext = dot === -1 ? '' : cand.slice(dot + 1).toLowerCase();
    // svg / xml 可携带脚本，按纯文本返回；html 补 CSP 防 base 劫持与表单外带。
    // 主站在 host.goose.gs.cn、用户站点与 API 在 page.goose.gs.cn，二者本就不同源；
    // 这里仍按内容类型收敛 MIME，避免用户上传内容被当作可执行文档解析。
    const scriptable = ext === 'svg' || ext === 'xml';
    const mime = scriptable ? 'text/plain; charset=utf-8' : (MIME[ext] || 'text/plain; charset=utf-8');
    const extra = (ext === 'html' || ext === 'htm')
      ? { 'Content-Security-Policy': "object-src 'none'; base-uri 'none'; form-action 'none'" }
      : {};

    return makeResponse(res.body, {
      contentType: mime,
      cache: 'public, max-age=60',
      headers: extra
    });
  }

  return notFound('内容未找到');
}
