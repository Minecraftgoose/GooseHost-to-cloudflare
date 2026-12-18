// ===== 多文件站点公共常量与路径校验 =====
// 建站上传（sites/project.js）与文件级读写（sites/project-file.js）共用同一份口径。

export const ALLOWED_EXTS = new Set([
  'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'md', 'markdown',
  'json', 'txt', 'text', 'svg', 'xml', 'yml', 'yaml', 'toml',
  'ini', 'conf', 'cfg', 'csv', 'ts', 'tsx', 'jsx', 'py',
  'c', 'cpp', 'cc', 'h', 'hpp', 'java', 'go', 'rs',
  'sh', 'bash', 'zsh', 'vue', 'svelte', 'wasm'
]);

export const MIME = {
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

/** 拒绝绝对路径、反斜杠与 .. 穿越 */
export function isSafePath(p) {
  if (!p || p.startsWith('/') || p.includes('\\')) return false;
  return !p.split('/').includes('..');
}

/** 扩展名白名单 */
export function checkExt(path) {
  const dot = path.lastIndexOf('.');
  const ext = dot === -1 ? '' : path.slice(dot + 1).toLowerCase();
  return ALLOWED_EXTS.has(ext);
}

export function extOf(path) {
  const dot = path.lastIndexOf('.');
  return dot === -1 ? '' : path.slice(dot + 1).toLowerCase();
}
