// ===== 站点额度 =====
// 额度只从 gh_site 读取，请求体里的任何额度字段都不参与判定。

const KB = 1024;

export const QUOTA_COLUMNS = 'owner_id, type, name, created_at, updated_at, visit_count, quota_total_kb, quota_purchased_at';

export const MAX_PROJECT_FILES = 30;

export const QUOTA_DEFAULTS = Object.freeze({
  baseProjectKb: 2048,
  baseSingleKb: 500,
  capProjectKb: 20480,
  capSingleKb: 2048,
  kbPerCoin: 100,
  maxCoins: 1000,
});

function intOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function quotaFor(site) {
  const isProject = site?.type === 'project';
  const d = QUOTA_DEFAULTS;
  const base = isProject ? d.baseProjectKb : d.baseSingleKb;
  const capKb = isProject ? d.capProjectKb : d.capSingleKb;
  const totalKb = Math.min(capKb, intOr(site?.quota_total_kb, base));
  return {
    isProject,
    totalKb,
    totalBytes: totalKb * KB,
    capKb,
    maxFiles: MAX_PROJECT_FILES,
    purchased: !!site?.quota_purchased_at,
  };
}

export function utf8Bytes(text) {
  return new TextEncoder().encode(String(text ?? '')).byteLength;
}

/** 兼容历史数据：站点名可能带 md/ 前缀，统一在此剥离 */
export function normalizeSlug(slug) {
  return String(slug ?? '').trim().replace(/^md\//, '');
}

export function zipB64Limit(quota) {
  return Math.min(Math.ceil(quota.totalBytes * 4 / 3 * 1.1), 40 * 1024 * 1024);
}

/**
 * 定价里只有 kb_per_coin 与 max_coins 参与 Worker 侧判定。
 * 额度上限（cap）由 quotaFor / QUOTA_DEFAULTS 决定，与扣额度的 coin_purchase RPC
 * 保持一致；SKU config 里即便写了 cap_project_kb / cap_single_kb 也不读取，
 * 避免留一个「看起来可配、实际不生效」的假象。
 */
export function pricingFrom(skuConfig) {
  const c = skuConfig || {};
  const d = QUOTA_DEFAULTS;
  return {
    kbPerCoin: intOr(c.kb_per_coin, d.kbPerCoin),
    maxCoins: intOr(c.max_coins, d.maxCoins),
  };
}

export function remainingCoins(quota, pricing) {
  const room = Math.max(0, quota.capKb - quota.totalKb);
  return Math.max(0, Math.min(pricing.maxCoins, Math.ceil(room / pricing.kbPerCoin)));
}

export function previewQuota(quota, coins, pricing) {
  const max = remainingCoins(quota, pricing);
  const eff = Math.max(0, Math.min(Number(coins) || 0, max));
  const totalKb = Math.min(quota.capKb, quota.totalKb + eff * pricing.kbPerCoin);
  return {
    effectiveCoins: eff,
    price: eff,
    gainKb: totalKb - quota.totalKb,
    totalKb,
    kbPerCoin: pricing.kbPerCoin,
  };
}
