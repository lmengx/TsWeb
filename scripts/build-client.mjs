import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import fs from "node:fs/promises";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const external = ["vue", "vue-router", "@tsweb/client"];
const plugins = [vue()];
export async function buildPluginClient(
  name,
  pluginDir = path.join(root, "plugins", name),
  outDir = path.join(pluginDir, "dist"),
) {
  const entry = path.join(pluginDir, "ui/index.js");
  try {
    await fs.access(entry);
  } catch {
    return;
  }
  await build({
    configFile: false,
    plugins,
    build: {
      outDir,
      emptyOutDir: true,
      cssCodeSplit: false,
      lib: {
        entry,
        formats: ["es"],
        fileName: () => "index.js",
        cssFileName: "style",
      },
      rollupOptions: { external, output: { inlineDynamicImports: true } },
    },
  });
  // A plugin without local CSS still follows the same stylesheet contract.
  try {
    await fs.access(path.join(outDir, "style.css"));
  } catch {
    await fs.writeFile(
      path.join(outDir, "style.css"),
      "/* No component styles. */\n",
    );
  }
}
export async function buildHost(
  publicDir = path.join(root, "plugins/web/public"),
) {
  await build({
    configFile: false,
    root: path.join(root, "client"),
    publicDir: false,
    plugins,
    build: {
      outDir: publicDir,
      emptyOutDir: true,
      rollupOptions: { external },
    },
  });
  await build({
    configFile: false,
    plugins,
    build: {
      outDir: publicDir,
      emptyOutDir: false,
      cssCodeSplit: false,
      lib: {
        entry: path.join(root, "client/sdk.js"),
        formats: ["es"],
        fileName: () => "sdk.js",
        cssFileName: "sdk",
      },
      rollupOptions: {
        external: ["vue", "vue-router"],
        output: { inlineDynamicImports: true },
      },
    },
  });
  await fs.mkdir(path.join(publicDir, "vendor"), { recursive: true });
  await fs.copyFile(
    path.join(root, "node_modules/vue/dist/vue.runtime.esm-browser.prod.js"),
    path.join(publicDir, "vendor/vue.js"),
  );
  await build({
    configFile: false,
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      __VUE_PROD_DEVTOOLS__: "false",
    },
    build: {
      outDir: path.join(publicDir, "vendor"),
      emptyOutDir: false,
      lib: {
        entry: path.join(root, "client/router-runtime.js"),
        formats: ["es"],
        fileName: () => "vue-router.js",
      },
      rollupOptions: { external: ["vue"] },
    },
  });
  const htmlFile = path.join(publicDir, "index.html");
  await fs.mkdir(path.join(publicDir, "licenses"), { recursive: true });
  await fs.copyFile(
    path.join(root, "node_modules/node-forge/LICENSE"),
    path.join(publicDir, "licenses/node-forge.txt"),
  );
  await fs.writeFile(
    htmlFile,
    (await fs.readFile(htmlFile, "utf8")).replace(
      "</head>",
      '<link rel="stylesheet" href="/sdk.css"></head>',
    ),
  );
}
export async function buildClients(names) {
  if (!names.length || names.includes("web")) await buildHost();
  const dirs = names.length
    ? names
    : await fs.readdir(path.join(root, "plugins"));
  for (const name of dirs) await buildPluginClient(name);
}
if (
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
)
  await buildClients(process.argv.slice(2));
