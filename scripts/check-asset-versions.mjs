#!/usr/bin/env node
// ===== 前端 immutable 资源版本号一致性检查 =====
//
// _headers 给 /dashboard/*.js|css 与若干根级脚本设了一年 immutable，
// 失效完全靠 HTML 里的 ?v= 戳。这个脚本保证：
//   1. 同一资源在所有 HTML 里使用同一个 ?v=；
//   2. _headers 注释里的 ?v= 与实际戳一致；
//   3. 每个 immutable 资源确实带有 ?v=。
// 改了资源却忘了同步版本号，CI 会直接失败，而不是让用户跑一年旧代码。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'front');
const IMMUTABLE = new Set([
  'theme.js', 'theme.css', 'squircle.js', 'auth-session.js', 'auth-errors.js', 'hcaptcha.js',
]);

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const htmls = walk(ROOT).filter(p => p.endsWith('.html'));
const versions = new Map();   // 资源名 -> Map(版本 -> [文件])

for (const p of htmls) {
  const text = fs.readFileSync(p, 'utf8');
  const relDir = path.relative(ROOT, path.dirname(p)).split(path.sep).join('/');
  for (const m of text.matchAll(/([A-Za-z0-9_./-]+\.(?:js|css))\?v=([0-9A-Za-z]+)/g)) {
    const ref = m[1];
    const key = path.posix.normalize(ref.startsWith('/')
      ? ref.slice(1) : path.posix.join(relDir, ref));
    const v = m[2];
    if (!versions.has(key)) versions.set(key, new Map());
    const map = versions.get(key);
    if (!map.has(v)) map.set(v, []);
    map.get(v).push(path.relative(ROOT, p));
  }
}

const problems = [];
for (const [name, map] of versions) {
  if (map.size > 1) {
    problems.push(`  ${name} 出现 ${map.size} 个版本号：` +
      [...map].map(([v, fs2]) => `${v}(${fs2.length}处)`).join('、'));
  }
}
// _headers 注释
const headers = fs.readFileSync(path.join(ROOT, '_headers'), 'utf8');
const headerV = [...headers.matchAll(/\?v=([0-9A-Za-z]+)/g)].map(m => m[1]);
const distinct = new Set([...versions.values()].flatMap(m => [...m.keys()]));
for (const v of headerV) {
  if (!distinct.has(v)) problems.push(`  _headers 注释里的 ?v=${v} 与 HTML 实际戳不一致`);
}
if (headerV.length && new Set(headerV).size > 1) problems.push('  _headers 注释里出现多个不同的 ?v=');

// immutable 资源必须带版本戳
for (const f of IMMUTABLE) {
  const used = htmls.some(p => new RegExp(f.replace('.', '\\.') + '\\?v=').test(fs.readFileSync(p, 'utf8')));
  if (used && !versions.has(f)) problems.push(`  ${f} 被引用但解析不到 ?v=`);
}

if (problems.length) {
  console.error('资源版本号不一致：\n' + problems.join('\n'));
  console.error('\n统一改完后，所有引用同一文件的 ?v= 必须相同，并同步 front/_headers 注释。');
  process.exit(1);
}
console.log(`资源版本号检查通过：${versions.size} 个资源、${htmls.length} 个 HTML、在用版本戳 ${[...distinct].join(', ')}`);
