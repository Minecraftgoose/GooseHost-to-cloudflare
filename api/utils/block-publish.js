// ===== 封锁规则快照发布（后台写规则 / 删除时联动写规则共用）=====
//
// 事实来源只有 public.gh_block_rules。每次写操作成功后重新编译整包快照写入
// Workers KV（gh:block:rules:current），Worker 热路径只读这一份，不查库。
// KV 是最终一致，变更最多约 60 秒全网可见。

import { rpc } from './admin-data.js';
import { BLOCK_SNAPSHOT_KEY } from './block-rules.js';

/**
 * 重新编译快照并写 KV。失败一律抛错让接口返回 5xx：
 * 后台显示「已保存」但线上没生效，比保存失败更危险。
 */
export async function publishSnapshot(supabase, env) {
  const snap = await rpc(supabase, 'admin_block_snapshot');
  const payload = {
    version: Number(snap?.version) || 0,
    generatedAt: snap?.generatedAt || new Date().toISOString(),
    rules: Array.isArray(snap?.rules) ? snap.rules : [],
  };
  const kv = env?.RATE_LIMIT_KV;
  if (!kv || typeof kv.put !== 'function') {
    throw new Error('RATE_LIMIT_KV 未绑定，无法发布封锁规则快照');
  }
  await kv.put(BLOCK_SNAPSHOT_KEY, JSON.stringify(payload));
  return { version: payload.version, ruleCount: payload.rules.length };
}
