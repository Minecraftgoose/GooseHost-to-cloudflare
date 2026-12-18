// ===== 多文件站点=====

import { unzipSync } from 'fflate';
import { isValidSlug } from '../utils/jwt.js';
import { makeSupabase, storageUrl } from '../utils/supabase.js';
import { jsonResp } from '../utils/response.js';
import { getPublicBaseUrl } from '../utils/site-url.js';
import { getClientIP } from '../utils/rate-limit.js';
import { runInBackground } from '../utils/request-context.js';
import { notFound } from './serve.js';
import { QUOTA_COLUMNS, zipB64Limit, MAX_PROJECT_FILES } from '../utils/site-quota.js';
import { parseCreateCoins, planCreateQuota, applyCreateQuota } from '../utils/create-quota.js';
import { listAllFileItems, removePaths } from '../utils/storage-cleanup.js';
import { guardSiteContent, guardResponse, textFilesFromProject } from '../utils/site-guard.js';
import { callRpc } from '../utils/rpc.js';
import { inspectZip } from '../utils/zip.js';

const ALLOWED_EXTS = new Set([
  'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'md', 'markdown',
  'json', 'txt', 'text', 'svg', 'xml', 'yml', 'yaml', 'toml',
  'ini', 'conf', 'cfg', 'csv', 'ts', 'tsx', 'jsx', 'py',
  'c', 'cpp', 'cc', 'h', 'hpp', 'java', 'go', 'rs',
  'sh', 'bash', 'zsh', 'vue', 'svelte', 'wasm'
]);

const MIME = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  cjs: 'text/javascript; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  text: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  yml: 'text/yaml; charset=utf-8',
  yaml: 'text/yaml; charset=utf-8',
  toml: 'text/plain; charset=utf-8',
  ini: 'text/plain; charset=utf-8',
  conf: 'text/plain; charset=utf-8',
  cfg: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  ts: 'text/plain; charset=utf-8',
  tsx: 'text/plain; charset=utf-8',
  jsx: 'text/plain; charset=utf-8',
  py: 'text/plain; charset=utf-8',
  c: 'text/plain; charset=utf-8',
  cpp: 'text/plain; charset=utf-8',
  cc: 'text/plain; charset=utf-8',
  h: 'text/plain; charset=utf-8',
  hpp: 'text/plain; charset=utf-8',
  java: 'text/plain; charset=utf-8',
  go: 'text/plain; charset=utf-8',
  rs: 'text/plain; charset=utf-8',
  sh: 'text/plain; charset=utf-8',
  bash: 'text/plain; charset=utf-8',
  zsh: 'text/plain; charset=utf-8',
  vue: 'text/plain; charset=utf-8',
  svelte: 'text/plain; charset=utf-8',
  wasm: 'application/wasm',
};

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function isSafePath(p) {
  if (!p || p.startsWith('/') || p.includes('\\')) return false;
  return !p.split('/').includes('..');
}

export async function handleCreateProject(request, env, corsHeaders, body, userId) {
  const slugInput = (body?.slug || '').trim().replace(/^md\//, '');
  if (!isValidSlug(slugInput)) {
    return jsonResp({ error: '站点名称无效（1-64字符，支持字母、数字、- _ . ~）' }, 400, corsHeaders);
  }
  const buyCoins = parseCreateCoins(body);
  if (buyCoins < 0) return jsonResp({ error: '扩容鹅币数无效' }, 400, corsHeaders);

  const zipB64 = String(body?.zip || '');
  if (!zipB64) return jsonResp({ error: '缺少 zip 数据' }, 400, corsHeaders);

  try {
    const supabase = makeSupabase(env);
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
    let purchaseDone = false;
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
      const dot = it.name.lastIndexOf('.');
      const ext = dot === -1 ? '' : it.name.slice(dot + 1).toLowerCase();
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
      try {
        oldItems = await listAllFileItems(env, 'projects', prefix);
      } catch (err) {
        console.warn('[project] 旧文件列表读取失败，本次覆盖不清理差集', err?.message);
      }
    }

    let site = existing;
    const createdNow = !overwrite;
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

    const uploaded = [];
    for (const [path, data] of toUpload) {
      const storagePath = `projects/${userId}/${slugInput}/${path}`;
      const res = await fetch(storageUrl(env, storagePath), {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          'Content-Type': MIME[path.split('.').pop().toLowerCase()] || 'application/octet-stream',
          'x-upsert': 'true'
        },
        body: data,
      });
      if (!res.ok) {
        if (!overwrite) {
          const written = uploaded.map(u => `projects/${userId}/${slugInput}/${u}`);
          if (written.length) {
            await supabase.storage.from('projects').remove(written).catch(() => {});
          }
          if (!purchaseDone) await supabase.from('gh_site').delete().eq('id', site.id);
        }
        return jsonResp({
          error: purchaseDone ? '文件上传失败，额度已保留，请重试同名提交' : '文件上传失败，请稍后重试'
        }, 500, corsHeaders);
      }
      uploaded.push(path);
    }

    if (overwrite) {
      const keep = new Set(toUpload.map(([path]) => prefix + path));
      const stale = oldItems.map(i => i.path).filter(pth => !keep.has(pth));
      if (stale.length) {
        const cleanErr = await removePaths(supabase, 'projects', stale);
        if (cleanErr) console.warn('[project] 旧文件清理失败', cleanErr.message);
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
    return jsonResp({ error: err.message }, 500, corsHeaders);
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
    const res = await fetch(storageUrl(env, storagePath), { headers: anonHeaders });
    if (!res.ok) continue;

    // 命中目录首页且地址没有尾斜杠时先规范化，相对资源按目录解析
    const isDirIndex = cand === 'index.html' || cand === 'index.md'
      || cand.endsWith('/index.html') || cand.endsWith('/index.md');
    if (isDirIndex && !hasTrailingSlash && !rawRel.includes('.')) {
      return new Response(null, {
        status: 301,
        headers: {
          'Location': url.pathname + '/' + url.search,
          'Cache-Control': 'public, max-age=3600'
        }
      });
    }

    if (cand === 'index.html' || cand === 'index.md') {
      // 与页面内容无关的计数：放到响应之后，不计入 TTFB
      await runInBackground(request, () => callRpc(env, 'increment_visit', { p_name: slug }));
    }
    const dot = cand.lastIndexOf('.');
    const ext = dot === -1 ? '' : cand.slice(dot + 1).toLowerCase();
    const mime = MIME[ext] || 'text/plain; charset=utf-8';

    return new Response(res.body, {
      headers: {
        'Content-Type': mime,
        'Cache-Control': 'public, max-age=60'
      }
    });
  }

  return notFound('内容未找到');
}
