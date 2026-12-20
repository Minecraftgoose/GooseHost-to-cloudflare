#!/usr/bin/env node
// ===== 限流档名一致性检查 =====
//
// rate-limit.js 里未知档名会静默退到最宽松的 normal 档（100/60），
// 既不抛错也不打日志。这个脚本把「写错一个字母」变成 CI 失败：
//   1. routes.js 的 rate: 'xxx' / rate: ['a','b'] 必须都在 RATE_LIMIT 里；
//   2. 全仓 requireRateLimit / checkRateLimit 的字面量档名同样校验；
//   3. SHORT_BINDING 指向的 binding 必须在 wrangler.toml 里声明且 limit/period 一致。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API = path.join(ROOT, 'api');

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const rateSrc = fs.readFileSync(path.join(API, 'utils/rate-limit.js'), 'utf8');
const actions = new Set([...rateSrc.matchAll(/^  ([a-z_]+):\s*\{ limit:/gm)].map(m => m[1]));
const cfgOf = {};
for (const m of rateSrc.matchAll(/^  ([a-z_]+):\s*\{ limit:\s*(\d+),\s*windowSec:\s*(\d+)/gm)) {
  cfgOf[m[1]] = { limit: Number(m[2]), period: Number(m[3]) };
}

const problems = [];
const seen = new Map();   // action -> 首次出现位置

function record(action, at) {
  if (!seen.has(action)) seen.set(action, at);
  if (!actions.has(action)) problems.push(`  ${at}: 未知限流档 '${action}'（会静默退到 normal）`);
}

// 1) 路由表声明
const routes = fs.readFileSync(path.join(API, 'routes.js'), 'utf8');
routes.split('\n').forEach((line, i) => {
  const m = line.match(/rate:\s*(?:\[([^\]]*)\]|'([^']+)')/);
  if (!m) return;
  const list = (m[1] || m[2] || '').replace(/'/g, '').split(',').map(x => x.trim()).filter(Boolean);
  for (const a of list) record(a, `routes.js:${i + 1}`);
});

// 2) 动态调用点的字面量档名
for (const p of walk(API).filter(f => f.endsWith('.js'))) {
  if (p.endsWith('utils/rate-limit.js')) continue;
  const text = fs.readFileSync(p, 'utf8');
  for (const m of text.matchAll(/(?:requireRateLimit|checkRateLimit)\s*\([^)]*?,\s*(?:env|request)\s*,\s*'([a-z_]+)'/g)) {
    record(m[1], `${path.relative(ROOT, p)}`);
  }
}

// 3) SHORT_BINDING 与 wrangler 声明一致
const toml = fs.readFileSync(path.join(API, 'wrangler.toml'), 'utf8');
const bindings = {};
for (const block of toml.split(/\[\[ratelimits\]\]/).slice(1)) {
  const name = block.match(/name\s*=\s*"([^"]+)"/);
  const limit = block.match(/limit\s*=\s*(\d+)/);
  const period = block.match(/period\s*=\s*(\d+)/);
  if (name && limit && period) bindings[name[1]] = { limit: Number(limit[1]), period: Number(period[1]) };
}
for (const m of rateSrc.matchAll(/^  ([a-z_]+):\s*'(RL_\d+_\d+)',?/gm)) {
  const [, action, binding] = m;
  const b = bindings[binding], c = cfgOf[action];
  if (!b) { problems.push(`  SHORT_BINDING['${action}'] → ${binding} 未在 wrangler.toml 声明`); continue; }
  if (!c) { problems.push(`  SHORT_BINDING['${action}'] 无对应 RATE_LIMIT 配置`); continue; }
  if (b.limit !== c.limit || b.period !== c.period) {
    problems.push(`  ${action}: RATE_LIMIT ${c.limit}/${c.period} 与 ${binding} ${b.limit}/${b.period} 不一致`);
  }
}

if (problems.length) {
  console.error('限流档名检查失败：\n' + problems.join('\n'));
  console.error(`\n可用档名：${[...actions].sort().join(', ')}`);
  process.exit(1);
}
console.log(`限流档名检查通过：${actions.size} 个档、${seen.size} 个在用、${Object.keys(bindings).length} 个 binding 全部对齐`);
