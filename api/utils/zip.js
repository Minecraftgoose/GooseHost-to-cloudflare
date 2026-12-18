// ===== ZIP 预检：解码 / 解压之前读中央目录做配额校验 =====

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;

function u16(d, o) { return d[o] | (d[o + 1] << 8); }
function u32(d, o) { return (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0; }

/**
 * 只读中央目录，返回 [{ name, size, compressedSize, method }]。
 * 不支持 ZIP64 / 加密包与明显损坏的结构，一律抛错。
 */
export function inspectZip(data) {
  if (!(data instanceof Uint8Array) || data.length < 22) throw new Error('zip 数据无效');

  let eocd = -1;
  const from = Math.max(0, data.length - 22 - 65535);
  for (let i = data.length - 22; i >= from; i--) {
    if (u32(data, i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip 结构无效（找不到中央目录）');

  const count = u16(data, eocd + 10);
  const cdSize = u32(data, eocd + 12);
  const cdOffset = u32(data, eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('不支持 ZIP64 压缩包');
  }
  if (cdOffset + cdSize > data.length) throw new Error('zip 结构无效（中央目录越界）');

  const out = [];
  let p = cdOffset;
  const end = cdOffset + cdSize;
  const dec = new TextDecoder('utf-8', { fatal: false });
  for (let n = 0; n < count; n++) {
    if (p + 46 > end || u32(data, p) !== CD_SIG) throw new Error('zip 结构无效（中央目录条目异常）');
    const method = u16(data, p + 10);
    const flags = u16(data, p + 8);
    const compressedSize = u32(data, p + 20);
    const size = u32(data, p + 24);
    const nameLen = u16(data, p + 28);
    const extraLen = u16(data, p + 30);
    const commentLen = u16(data, p + 32);
    const next = p + 46 + nameLen + extraLen + commentLen;
    if (next > end) throw new Error('zip 结构无效（文件名越界）');
    if (flags & 0x1) throw new Error('不支持加密压缩包');
    if (compressedSize === 0xffffffff || size === 0xffffffff) throw new Error('不支持 ZIP64 压缩包');
    out.push({
      name: dec.decode(data.subarray(p + 46, p + 46 + nameLen)),
      size, compressedSize, method,
    });
    p = next;
  }
  return out;
}
