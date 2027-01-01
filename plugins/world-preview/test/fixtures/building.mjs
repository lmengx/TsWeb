import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
export function buildingFile(
  width = 3,
  height = 2,
  edit = () => {},
  compression = "gzip",
) {
  const raw = Buffer.alloc(width * height * 14);
  for (let x = 0; x < width; x++)
    for (let y = 0; y < height; y++) {
      const i = (x * height + y) * 14;
      raw.writeUInt16LE(x + y * 10, i);
      raw.writeUInt16LE(0x20, i + 5);
      edit(raw, i, x, y);
    }
  const doc = {
    format: "tsweb-building",
    formatVersion: 1,
    size: { width, height },
    meta: {
      name: "测试房屋",
      author: "builder",
      createdAt: "2026-10-23",
      source: { world: "saved-world" },
    },
    tile: {
      encoding: "raw14",
      compression,
      expectedCount: width * height,
      checksum: createHash("sha256").update(raw).digest("hex"),
      data: (compression === "gzip" ? gzipSync(raw) : raw).toString("base64"),
    },
    entities: [
      { type: "sign", x: 0, y: 0, text: "never expose secret contents" },
    ],
  };
  return { raw, doc, bytes: Buffer.from(JSON.stringify(doc)) };
}
