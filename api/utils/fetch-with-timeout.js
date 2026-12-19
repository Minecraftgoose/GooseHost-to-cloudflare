// ===== 统一的上游 fetch（强制超时）=====
//
// 所有 Auth 代理 / Storage 读写 / 外部服务调用都从这里走，
// 上游挂起时最多等 UPSTREAM_FETCH_TIMEOUT_MS（默认 10s），不会占死 isolate。
// 调用方已自带 signal 时保留原 signal（callRpc、chat 流式等有自己的控制流）。

const DEFAULT_TIMEOUT_MS = 10_000;

export function upstreamTimeoutMs(env) {
  const raw = env?.UPSTREAM_FETCH_TIMEOUT_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.max(n, 500), 120_000) : DEFAULT_TIMEOUT_MS;
}

/** 与 fetch 同签名，额外第三个参数为 Worker env（仅用于读超时配置）。 */
export function fetchWithTimeout(url, init = {}, env = null) {
  const signal = init?.signal || AbortSignal.timeout(upstreamTimeoutMs(env));
  return fetch(url, { ...init, signal });
}
