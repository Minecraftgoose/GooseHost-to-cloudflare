// ===== 鹅币数额统一校验 =====
//
// 三个入口（创建时扩容 / 直接购买额度 / 管理员调账）共用一套边界，
// 避免某个入口把负数、超大整数或 NaN 直接交给 coin_purchase / coin_adjust。
// RPC 在 Supabase 侧实现，Worker 层仍需在边界上把经济性兜住。

export const MAX_COIN_AMOUNT = 1_000_000;

/** 消费 / 购买额度：非负鹅币数，非法返回 -1。 */
export function parseCoinAmount(raw) {
  if (raw === '' || raw == null) return 0;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0 || n > MAX_COIN_AMOUNT) return -1;
  return n;
}

/** 管理员调账：有符号、非零、有界，非法返回 null（0 是合法 delta 之外的哨兵，不能用它表示错误）。 */
export function parseCoinDelta(raw) {
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n === 0 || Math.abs(n) > MAX_COIN_AMOUNT) return null;
  return n;
}
