// ===== 站点额度 =====
// 额度只从 gh_site 读取，请求体里的任何额度字段都不参与判定。

const MB = 1024 * 1024;
const KB = 1024;

export const QUOTA_COLUMNS = 'owner_id, type, name, created_at, updated_at, visit_count, quota_total_mb, quota_max_files, quota_max_file_kb, quota_purchased_at';

export const QUOTA_DEFAULTS = Object.freeze({
  baseTotalMb: 2,
  baseMaxFiles: 30,
  baseFileKbProject: 200,
  baseFileKbSingle: 500,
  capTotalMb: 20,
  capMaxFiles: 200,
  capMaxFileKb: 2048,
  filesPerMb: 10,
  unitPrice: 1,
  maxAddMb: 18,
});

function intOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function quotaFor(site) {
  const isProject = site?.type === 'project';
  const d = QUOTA_DEFAULTS;
  const totalMb = Math.min(d.capTotalMb, intOr(site?.quota_total_mb, d.baseTotalMb));
  const maxFiles = Math.min(d.capMaxFiles, intOr(site?.quota_max_files, d.baseMaxFiles));
  const baseFileKb = isProject ? d.baseFileKbProject : d.baseFileKbSingle;
  const maxFileKb = Math.min(d.capMaxFileKb, intOr(site?.quota_max_file_kb, baseFileKb));
  const maxFileBytes = maxFileKb * KB;
  return {
    isProject,
    totalMb,
    maxFiles,
    maxFileKb,
    maxFileBytes,
    totalBytes: isProject ? totalMb * MB : maxFileBytes,
    purchased: !!site?.quota_purchased_at,
  };
}

export function utf8Bytes(text) {
  return new TextEncoder().encode(String(text ?? '')).byteLength;
}

export function zipB64Limit(quota) {
  const raw = Math.ceil(quota.totalBytes * 4 / 3 * 1.1);
  return Math.min(raw, 40 * MB);
}

export function remainingAddMb(site, quota) {
  const d = QUOTA_DEFAULTS;
  const room = quota.isProject
    ? d.capTotalMb - quota.totalMb
    : Math.ceil((d.capMaxFileKb - quota.maxFileKb) / 1024);
  return Math.max(0, Math.min(d.maxAddMb, room));
}

export function previewQuota(site, quota, addMb) {
  const d = QUOTA_DEFAULTS;
  const eff = Math.max(0, Math.min(Number(addMb) || 0, remainingAddMb(site, quota)));
  const totalMb = quota.isProject ? Math.min(d.capTotalMb, quota.totalMb + eff) : quota.totalMb;
  const maxFiles = quota.isProject
    ? Math.min(d.capMaxFiles, d.baseMaxFiles + (totalMb - d.baseTotalMb) * d.filesPerMb)
    : quota.maxFiles;
  const maxFileKb = Math.min(d.capMaxFileKb, quota.maxFileKb + eff * 1024);
  return { effectiveAddMb: eff, price: eff * d.unitPrice, totalMb, maxFiles, maxFileKb };
}
