// Local-only, read selected parts. Never unpack onto disk or trust declared sizes.
const MiB = 1024 * 1024;

export async function boundedBytes(stream, max, signal) {
  const reader = stream.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > max) throw Error("too-large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const all = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let j = 0; j < 8; j++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0);
  return i;
});

function crc32(data) {
  let crc = -1;
  for (const b of data) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

export function decode(bytes, html = false) {
  let charset = "utf-8";
  if (bytes[0] === 255 && bytes[1] === 254) charset = "utf-16le";
  else if (bytes[0] === 254 && bytes[1] === 255) charset = "utf-16be";
  else if (html) {
    const prefix = new TextDecoder().decode(bytes.subarray(0, 2048));
    const declared = /<meta\b[^>]*?\bcharset\s*=\s*["']?([\w-]+)|<\?xml\b[^>]*?\bencoding=["']([\w-]+)/i.exec(prefix);
    if (declared && !(bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191)) {
      charset = declared[1] || declared[2];
    }
  }
  try {
    const text = new TextDecoder(charset, { fatal: true }).decode(bytes);
    if (text.includes("\0")) throw Error("binary");
    return text;
  } catch {
    throw Error("unsupported-encoding");
  }
}

// ZIP32, stored or raw deflate. No external targets, encrypted or ambiguous entries.
export function archive(bytes, signal) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = i => view.getUint16(i, true);
  const u32 = i => view.getUint32(i, true);
  const invalid = () => { throw Error("invalid-archive"); };
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65557) &&
         (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
  if (end < Math.max(0, bytes.length - 65557) || u32(end + 4) !== 0) invalid();
  let at = u32(end + 16);
  const count = u16(end + 10);
  if (!count || count > 20000 || at + u32(end + 12) !== end) invalid();
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || u32(at) !== 0x02014b50 || u16(at + 28) > 2048) invalid();
    const name = decode(bytes.subarray(at + 46, at + 46 + u16(at + 28)));
    if (entries.has(name)) invalid();
    entries.set(name, at);
    at += 46 + u16(at + 28) + u16(at + 30) + u16(at + 32);
  }
  if (at !== end) invalid();
  let budget = 64 * MiB;
  return async (name, optional = false) => {
    signal?.throwIfAborted();
    const p = entries.get(name);
    if (p == null && optional) return "";
    if (p == null || (u16(p + 8) & 1)) invalid();
    const method = u16(p + 10), size = u32(p + 24), compressed = u32(p + 20);
    if (size > 32 * MiB || (budget -= size) < 0) throw Error("too-large");
    const header = u32(p + 42);
    if (header + 30 > end || u32(header) !== 0x04034b50 || u16(header + 8) !== method) invalid();
    const start = header + 30 + u16(header + 26) + u16(header + 28);
    if (start + compressed > u32(end + 16)) invalid();
    let data = bytes.subarray(start, start + compressed);
    if (method === 8) {
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      data = await boundedBytes(stream, size, signal);
    } else if (method !== 0) invalid();
    if (data.length !== size || crc32(data) !== u32(p + 16)) invalid();
    return decode(data, true);
  };
}
