#!/usr/bin/env node
// ===== 全仓 no-undef 检查 =====
//
// esbuild 打包不会把「未定义的标识符」当错误（可能是运行时全局），
// 只有请求真正执行到那一行才抛 ReferenceError。曾因此漏掉
// sites/project.js 用了 MIME 却没 import，线上建 project 站点 500。
// 这个脚本用 acorn + eslint-scope 在构建前把这类问题拦下来。

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 依赖装在 api/node_modules（CI 在 api 目录下 npm ci），从那里解析。
const require = createRequire(path.join(ROOT, 'api', 'package.json'));
// 依赖由 CI/本地检查环境提供；找不到时给出明确提示而不是静默跳过。
let acorn, eslintScope;
try {
  acorn = require('acorn');
  eslintScope = require('eslint-scope');
} catch {
  console.error('check-undef 需要 acorn 与 eslint-scope，请先安装：');
  console.error('  npm install --no-save acorn eslint-scope --registry=https://mirrors.tencent.com/npm/');
  process.exit(2);
}

// Worker / ESM / JS 标准内置。按需补充，不要为了过检查把真实标识符加进来。
const GLOBALS = new Set([
  'globalThis', 'self', 'console', 'crypto', 'fetch', 'Request', 'Response', 'Headers',
  'URL', 'URLSearchParams', 'URLPattern', 'AbortController', 'AbortSignal',
  'ReadableStream', 'WritableStream', 'TransformStream', 'CompressionStream', 'DecompressionStream',
  'TextEncoder', 'TextDecoder', 'atob', 'btoa', 'structuredClone',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask',
  'JSON', 'Math', 'Date', 'Number', 'String', 'Boolean', 'Array', 'Object', 'Promise',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'Symbol', 'BigInt', 'Intl', 'RegExp',
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'AggregateError',
  'Uint8Array', 'Int8Array', 'Uint16Array', 'Int16Array', 'Uint32Array', 'Int32Array',
  'Float32Array', 'Float64Array', 'ArrayBuffer', 'DataView', 'BigInt64Array', 'BigUint64Array',
  'NaN', 'Infinity', 'undefined', 'isNaN', 'isFinite', 'parseInt', 'parseFloat',
  'encodeURI', 'decodeURI', 'encodeURIComponent', 'decodeURIComponent', 'escape', 'unescape',
]);

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.name.endsWith('.js') || e.name.endsWith('.mjs')) out.push(p);
  }
  return out;
}

const problems = [];
for (const p of walk(path.join(ROOT, 'api'))) {
  const code = fs.readFileSync(p, 'utf8');
  let ast;
  try {
    ast = acorn.parse(code, { ecmaVersion: 2022, sourceType: 'module', locations: true, ranges: true });
  } catch (e) {
    problems.push(`  ${path.relative(ROOT, p)}: 语法解析失败 ${e.message}`);
    continue;
  }
  const sm = eslintScope.analyze(ast, { ecmaVersion: 2022, sourceType: 'module' });
  // 模块作用域的 through 含所有未解析引用；已由 import 引入的会被 resolve 掉。
  // globalScope.through 是「逐层上报后仍无定义」的引用，才是真正的 no-undef。
  for (const ref of sm.globalScope.through) {
    const name = ref.identifier.name;
    if (GLOBALS.has(name)) continue;
    problems.push(`  ${path.relative(ROOT, p)}:${ref.identifier.loc.start.line}: 未定义 '${name}'`);
  }
}

if (problems.length) {
  console.error('no-undef 检查失败：\n' + [...new Set(problems)].join('\n'));
  console.error('\n补 import 或本地定义；若确属运行时全局，才加到 GLOBALS 白名单。');
  process.exit(1);
}
console.log(`no-undef 检查通过：${walk(path.join(ROOT, 'api')).length} 个 Worker 模块，0 个未解析标识符`);
