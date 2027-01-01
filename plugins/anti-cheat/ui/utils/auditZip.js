// Small, flat UTF-8 archive. Use browser-native raw deflate when supported;
// otherwise use the ZIP store method. The audit row cap keeps sizes below ZIP64.
const encoder = new TextEncoder();
const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});
function crc32(bytes) {
  let crc = -1;
  for (const b of bytes) crc = (crc >>> 8) ^ table[(crc ^ b) & 255];
  return (crc ^ -1) >>> 0;
}
async function compress(bytes) {
  try {
    const stream = new Blob([bytes])
      .stream()
      .pipeThrough(new CompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return bytes;
  }
}
function header(...values) {
  const view = new DataView(
    new ArrayBuffer(values.reduce((n, v) => n + (Array.isArray(v) ? 4 : 2), 0)),
  );
  let offset = 0;
  for (const v of values) {
    if (Array.isArray(v)) {
      view.setUint32(offset, v[0], true);
      offset += 4;
    } else {
      view.setUint16(offset, v, true);
      offset += 2;
    }
  }
  return new Uint8Array(view.buffer);
}
export async function auditZip(files) {
  const local = [],
    central = [];
  let offset = 0,
    length = 0;
  for (const [path, content] of Object.entries(files)) {
    const name = encoder.encode(path),
      raw = encoder.encode(content),
      data = await compress(raw);
    const fields = [
      20,
      0x800,
      data === raw ? 0 : 8,
      0,
      33,
      [crc32(raw)],
      [data.length],
      [raw.length],
      name.length,
      0,
    ];
    const entry = header([0x04034b50], ...fields);
    const index = header([0x02014b50], 20, ...fields, 0, 0, 0, [0], [offset]);
    local.push(entry, name, data);
    central.push(index, name);
    offset += entry.length + name.length + data.length;
    length += index.length + name.length;
  }
  const n = Object.keys(files).length;
  return new Blob(
    [
      ...local,
      ...central,
      header([0x06054b50], 0, 0, n, n, [length], [offset], 0),
    ],
    { type: "application/zip" },
  );
}
