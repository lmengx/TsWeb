// Standalone, local-only demo. No production assets or APIs are modified.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";

const root = fileURLToPath(new URL("../", import.meta.url));
const projectile = process.argv.includes("--projectiles");
const shared = projectile && process.argv.includes("--shared");
const source = path.join(
  root,
  "plugins/anti-cheat/ui/previews",
  projectile ? "projectile-plans" : "plans",
);
const assets = path.join(root, "plugins/data-items/client/img");
const dest = path.join(
  root,
  shared ? "tmp/anti-cheat-shared" : projectile ? "tmp/anti-cheat-projectiles" : "tmp/anti-cheat-plans",
);
const file = path.join(dest, "index.html");
const images = {};
const define = { "process.env.NODE_ENV": '"production"' };
if (shared) define.__LOCAL_CATALOG__ = "null";
for (const folder of shared ? [] : ["Boss", "img"]) {
  const files = (await fs.readdir(path.join(assets, folder))).filter((n) =>
    /\.(png|webp)$/i.test(n),
  );
  // 弹幕与物品共用数字编号，组合进度的物品图标使用独立命名空间。
  if (projectile && folder === "img") {
    const { stages } = await import("../plugins/anti-cheat/item-plan-data.js");
    for (const [, id] of stages)
      if (typeof id === "number") {
        const data = await fs.readFile(
          path.join(assets, folder, "Item_" + id + ".png"),
        );
        images["stage-" + id] =
          "data:image/png;base64," + data.toString("base64");
      }
    continue;
  }
  for (let i = 0; i < files.length; i += 80) {
    await Promise.all(
      files.slice(i, i + 80).map(async (name) => {
        const data = await fs.readFile(path.join(assets, folder, name));
        images[name.split(".")[0].replace(/^Item_/, "")] =
          "data:image/" +
          name.split(".").at(-1) +
          ";base64," +
          data.toString("base64");
      }),
    );
  }
}
if (projectile && !shared) {
  const { withSources } = await import("../plugins/anti-cheat/ui/api/projectileDataApi.js");
  const json = async (file) => JSON.parse(await fs.readFile(path.join(root, file), "utf8"));
  const catalog = withSources(
    await json("plugins/data-projectiles/client/ProjectileData.json"),
    await json("plugins/data-items/client/ID.json"),
    await json("plugins/data-projectiles/client/ProjectileSources.json"),
  );
  define.__LOCAL_CATALOG__ = JSON.stringify(catalog);
  const sourceIds = new Set(catalog.list.map((entry) => entry.sources[0]).filter(Boolean));
  for (const id of sourceIds) {
    const icon = await fs.readFile(
      path.join(assets, "img", "Item_" + id + ".png"),
    );
    images["source-" + id] = "data:image/png;base64," + icon.toString("base64");
  }
  const dir = path.join(root, "plugins/data-projectiles/client/img/proj");
  for (const file of await fs.readdir(dir)) {
    const id = /^proj_(\d+)\.png$/.exec(file)?.[1];
    if (!id) continue;
    const bytes = await fs.readFile(path.join(dir, file));
    const type = bytes.toString("ascii", 0, 3) === "GIF" ? "gif" : "png";
    images[id] = "data:image/" + type + ";base64," + bytes.toString("base64");
  }
  images.fallback =
    "data:image/svg+xml," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="#8a99b4" stroke-width="2"/><circle cx="12" cy="12" r="4" fill="#8a99b4"/></svg>',
    );
}
const result = await build({
  configFile: false,
  root: source,
  plugins: [vue()],
  define,
  build: {
    write: false,
    minify: "esbuild",
    cssCodeSplit: false,
    lib: {
      entry: path.join(source, "main.js"),
      name: "PlanPreview",
      formats: ["iife"],
    },
  },
});
const js = result[0].output.find((f) => f.type === "chunk").code;
const css = result[0].output.find((f) => f.fileName.endsWith(".css")).source;
const html = `<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: ${shared ? "'self'; connect-src 'self'" : ""}; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${projectile ? "弹幕" : "物品"}限制方案 · TSWeb 本地预览</title><link rel="icon" href="data:,"><style>${css}</style></head>
<body><div id="app"></div><script>window.sprites=${JSON.stringify(shared ? null : images)};</script>
<script>${js.replaceAll(/<\/script/gi, "<\\/script")}</script></body></html>`;
await fs.mkdir(dest, { recursive: true });
await fs.writeFile(file, html);
console.log(file);
if (process.argv.includes("--serve")) {
  const server = createServer(async (req, res) => {
    if (!["/", "/index.html"].includes(req.url.split("?")[0]))
      return res.writeHead(404).end();
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(await fs.readFile(file));
  });
  const port = projectile ? 4192 : 4189;
  server.listen(port, "127.0.0.1", () =>
    console.log("http://127.0.0.1:" + port + "/"),
  );
}
