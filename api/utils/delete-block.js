// ===== 删除用户时联动拉黑邮箱 / 拦截注册来源 IP =====
//
// 两个入口共用：POST /api/admin/delete-user 与 POST /api/admin/batch-users。
// 规则一律 mode='block'、enabled=true（不经过观察期），写完立刻重发快照。
//
// 邮箱用完整地址精确拉黑，复用 gh_block_rules 现有的 email_domain 类型，
// 值里带 @ 的规则在 block-rules.js 里走精确匹配，不会误伤同域名的正常用户。
// IP 优先取注册时记录的 KV 明文，缺失时回退到 gh_site.ip_address（建站 IP）。

import { normalizeRule, hitsSafeList, parseIp } from './block-rules.js';
import { publishSnapshot } from './block-publish.js';
import { readSignupIps } from './signup-ip.js';

const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{1,64}$/;
const MAX_RULES = 24;

/** 这些地址写进规则表只会误伤内网/本机，且一定不是攻击来源 */
function isBlockableIp(ip, env) {
  if (!parseIp(ip)) return false;
  const s = String(ip).toLowerCase();
  if (s === '::1' || s === '::' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe80:')) return false;
  const n = parseIp(ip);
  if (n.bits !== 32) return true;
  const a = Number((n.num >> 24n) & 255n), b = Number((n.num >> 16n) & 255n);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  return !hitsSafeList(s, 'ip', env);
}

/**
 * 删除前采集：邮箱、注册来源 IP、名下站点的建站 IP。
 * 站点记录与 Auth 账号删除后就查不到，必须在删除之前跑。
 * 用一次 listUsers + 一次 .in() 查询覆盖整批，避免把子请求数吃满。
 */
export async function collectDeleteContext(supabase, env, uids, flags = {}) {
  const strictEmail = flags.blockEmail === true;
  const strictIp = flags.blockSignupIp === true;
  const ids = [...new Set((uids || []).map(x => String(x || '').trim()).filter(Boolean))];
  const ctx = new Map(ids.map(id => [id, { email: '', ips: new Set(), signupIp: '' }]));
  if (!ids.length) return ctx;

  const [userRes, siteRes, kvMap] = await Promise.all([
    supabase.auth.admin.listUsers({ page: 1, perPage: 1000 }),
    supabase.from('gh_site').select('owner_id, ip_address').in('owner_id', ids),
    readSignupIps(env, ids),
  ]);

  const users = userRes?.data?.users || [];
  const emailMap = new Map(users.map(u => [u.id, String(u.email || '').toLowerCase()]));
  // listUsers 失败时逐项兜底（单项删除只多 1 次请求）
  if (userRes?.error) {
    console.error('[delete-block] listUsers 失败:', userRes.error.message);
    const failures = [];
    await Promise.all(ids.map(async (uid) => {
      try {
        const r = await supabase.auth.admin.getUserById(uid);
        const u = r?.data?.user || r?.data;
        if (u?.email) emailMap.set(uid, String(u.email).toLowerCase());
        else failures.push(uid);
      } catch (_) { failures.push(uid); }
    }));
    // 严格模式：邮箱采集不完整就不能保证「删号后拉黑邮箱」，直接中止删除。
    if (strictEmail && failures.length) {
      throw new Error('无法读取待删除用户的邮箱，联动封禁不完整，已中止删除');
    }
  }

  const siteIps = new Map();
  if (!siteRes?.error) {
    for (const row of siteRes.data || []) {
      if (!siteIps.has(row.owner_id)) siteIps.set(row.owner_id, new Set());
      if (row.ip_address) siteIps.get(row.owner_id).add(String(row.ip_address).trim());
    }
  } else {
    console.error('[delete-block] 站点 IP 查询失败:', siteRes.error.message);
    if (strictIp && ids.some(id => !kvMap.get(id))) {
      throw new Error('无法读取用户站点 IP，联动封禁不完整，已中止删除');
    }
  }

  for (const uid of ids) {
    const c = ctx.get(uid);
    c.email = EMAIL_RE.test(emailMap.get(uid) || '') ? emailMap.get(uid) : '';
    c.signupIp = kvMap.get(uid) || '';
    if (c.signupIp) c.ips.add(c.signupIp);
    for (const ip of siteIps.get(uid) || []) c.ips.add(ip);
  }
  return ctx;
}

/** 生成待写规则；纯逻辑，便于无网络自测 */
export function buildDeleteBlockRules(ctx, uids, flags, env) {
  const rules = [];
  const seen = new Set();
  const skipped = [];
  // 去重（同一 IP 被多个用户共享）属正常；触到上限则必须进 skipped，
  // 让调用方 503 中止删除，绝不能把「没封成」伪装成「已封完」。
  const push = (r, uid) => {
    const k = r.kind + ':' + r.value;
    if (seen.has(k)) return;
    if (rules.length >= MAX_RULES) {
      skipped.push({ uid, reason: `规则数超过上限 ${MAX_RULES}` });
      return;
    }
    seen.add(k);
    rules.push(r);
  };
  for (const uid of uids || []) {
    const c = ctx.get(uid);
    if (!c) continue;
    if (flags.blockEmail) {
      if (c.email) push({ kind: 'email_domain', value: c.email, mode: 'block', enabled: true, note: '删除用户时拉黑邮箱' }, uid);
      else skipped.push({ uid, reason: '无可用邮箱' });
    }
    if (flags.blockSignupIp) {
      const ips = [...c.ips].filter(ip => isBlockableIp(ip, env));
      if (!ips.length) skipped.push({ uid, reason: '无可用注册/建站 IP' });
      for (const ip of ips) {
        push({
          kind: 'ip', value: ip, mode: 'block', enabled: true,
          note: ip === c.signupIp ? '删除用户时拦截注册 IP' : '删除用户时拦截建站 IP（无注册记录）',
        }, uid);
      }
    }
  }
  return { rules, skipped, truncated: skipped.some(s => s.reason.startsWith('规则数超过上限')) };
}

/** 一次性 upsert（同值已存在的观察规则直接升级为拦截），随后重发快照 */
export async function applyDeleteBlockRules(supabase, env, rules) {
  const report = { written: 0, skipped: 0, errors: [], snapshot: null, complete: true, warning: null };
  const rows = [];
  for (const r of rules) {
    const n = normalizeRule(r);
    if (n.error) { report.errors.push(n.error); continue; }
    if (hitsSafeList(n.value, n.kind, env)) { report.skipped += 1; continue; }
    rows.push({
      kind: n.kind, value: n.value, mode: 'block', enabled: true,
      note: n.note, expires_at: null, created_by: 'admin-delete',
    });
  }
  if (!rows.length) return report;

  let err = null;
  try {
    const res = await supabase.from('gh_block_rules')
      .upsert(rows, { onConflict: 'kind,value', ignoreDuplicates: false });
    if (res.error) throw new Error(res.error.message);
    report.written = rows.length;
  } catch (e) {
    err = e;
  }

  // 万一表上没有 (kind,value) 唯一约束，退化成逐条查后写。
  // rows 最多 MAX_RULES(24) 条，全部写入：丢弃任何一条都会静默变成「没封成」。
  if (err) {
    console.error('[delete-block] upsert 失败，走逐条兜底:', err.message);
    report.written = 0;
    for (const row of rows) {
      try {
        const q = await supabase.from('gh_block_rules')
          .select('id, mode, enabled').eq('kind', row.kind).eq('value', row.value).maybeSingle();
        if (q.error) throw new Error(q.error.message);
        const w = q.data
          ? await supabase.from('gh_block_rules').update({
              mode: 'block', enabled: true, note: row.note, expires_at: null,
            }).eq('id', q.data.id)
          : await supabase.from('gh_block_rules').insert(row);
        if (w.error) throw new Error(w.error.message);
        report.written += 1;
      } catch (e2) { report.errors.push(row.value + ': ' + e2.message); }
    }
  }

  try {
    report.snapshot = await publishSnapshot(supabase, env);
  } catch (e) {
    report.errors.push('快照发布失败：' + e.message);
  }
  report.complete = report.errors.length === 0 && report.written === rows.length;
  if (!report.complete) report.warning = '联动封禁规则未完整写入，删除操作已中止';
  return report;
}
