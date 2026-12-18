// ===== 注册入口统一邮箱守卫 =====
// 唯一事实来源：public.gh_block_rules → Workers KV 快照。
// 快照不可用时拒绝注册，不再回退到任何本地静态名单。

import { loadBlockSnapshot, compileSnapshot, matchEmail } from '../utils/block-rules.js';
import { recordBlockHit } from '../utils/block-audit.js';

export async function assertEmailAllowed(request, env, email) {
  const snap = await loadBlockSnapshot(env, request);
  const pathname = (() => { try { return new URL(request.url).pathname; } catch { return ''; } })();

  if (!snap.rules || snap.rules.length === 0) {
    console.error('[email-guard] 封锁快照为空，拒绝注册');
    return { allowed: false, error: '注册服务暂不可用，请稍后重试' };
  }

  const rule = matchEmail(email, compileSnapshot(snap));
  if (!rule) return { allowed: true };

  recordBlockHit(request, env, {
    rule, kind: 'email_domain', actorRaw: String(email).toLowerCase(), path: pathname,
  });

  if (rule.mode === 'block') {
    return {
      allowed: false,
      error: String(rule.value || '').includes('@')
        ? '该邮箱已被列入黑名单，无法再次注册'
        : '暂不支持该邮箱域名，请使用真实邮箱',
    };
  }

  console.info('[email-guard] observe 命中:', { ruleId: rule.id, value: rule.value, path: pathname });
  return { allowed: true, observe: true };
}
