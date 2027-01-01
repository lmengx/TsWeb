import { sha256 } from "../catalog.js";

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Small stored ZIP fixtures exercise the production reader without downloading third-party code.
export function archive(entries) {
  const local = [],
    central = [];
  let offset = 0;
  for (const [file, content] of entries) {
    const name = Buffer.from(file),
      bytes = Buffer.from(content);
    const header = Buffer.alloc(30),
      directory = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(bytes.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(name.length, 26);
    directory.writeUInt32LE(0x02014b50);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(0x800, 8);
    directory.writeUInt32LE(crc32(bytes), 16);
    directory.writeUInt32LE(bytes.length, 20);
    directory.writeUInt32LE(bytes.length, 24);
    directory.writeUInt16LE(name.length, 28);
    directory.writeUInt32LE(offset, 42);
    local.push(header, name, bytes);
    central.push(directory, name);
    offset += header.length + name.length + bytes.length;
  }
  const end = Buffer.alloc(22),
    listing = Buffer.concat(central);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(listing.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, listing, end]);
}
export const manifestRow = (assemblyName, dependencies = [], extras = {}) => ({
  Name: `${assemblyName} 中文`,
  Version: "1.2.0.0",
  Author: "Tester",
  Description: { "zh-CN": `${assemblyName} 说明` },
  AssemblyName: assemblyName,
  Path: `${assemblyName}.dll`,
  Dependencies: dependencies,
  HotReload: true,
  ...extras,
});
export const zip = archive([
  [
    "Plugins.json",
    JSON.stringify([
      manifestRow("Probe", ["Dependency"]),
      manifestRow("Dependency"),
    ]),
  ],
  ["Plugins/Probe.dll", "probe bytes"],
  ["Plugins/Dependency.dll", "dependency bytes"],
]);
export const meta = {
  repository: "UnrealMultiple/TShockPlugin",
  assetId: 123,
  sha256: sha256(zip),
  updatedAt: "2026-10-10T00:00:00Z",
  digestVerified: true,
};
export const github = () => ({
  assets: [
    {
      id: meta.assetId,
      name: "Plugins.zip",
      size: zip.length,
      digest: `sha256:${meta.sha256}`,
      updated_at: meta.updatedAt,
      browser_download_url:
        "https://github.com/UnrealMultiple/TShockPlugin/releases/download/V1.0.0.0/Plugins.zip",
    },
  ],
});
export const upstreamFetch = async (url) =>
  new Response(
    String(url).includes("/releases/tags/") ? JSON.stringify(github()) : zip,
  );
