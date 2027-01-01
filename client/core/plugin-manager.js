import { sidebarDefinition, pageSidebar } from "./sidebar.js";
import { NAV_ORDER } from "./navigation-order.js";
/** Frontend lifecycle: every registration and stylesheet belongs to one plugin. */
export class PluginManager {
  constructor({
    registry,
    loadStyle,
    importModule = (url) => import(/* @vite-ignore */ url),
    context = {},
    beforeDispose = async () => {},
    onError = () => {},
  }) {
    Object.assign(this, {
      registry,
      loadStyle,
      importModule,
      context,
      beforeDispose,
      onError,
    });
    this.loaded = new Map();
    this.registry.sidebar ||= [];
    this.registry.initSteps ||= [];
    this.queue = Promise.resolve();
  }

  sync(manifests) {
    const operation = this.queue.then(() => this.reconcile(manifests));
    this.queue = operation.catch(() => {});
    return operation;
  }

  // Unloading the previous generation and importing the next one empties the
  // registry for a while. Whoever reads that registry must not mistake the gap
  // for a real removal, so the whole pass is flagged as reconciliation.
  async reconcile(manifests) {
    const state = this.context.state;
    if (state) state.pluginsReconciling = true;
    try {
      await this.reconcileNow(manifests);
    } finally {
      if (state) state.pluginsReconciling = false;
    }
  }

  async reconcileNow(manifests) {
    const signature = (p) =>
      JSON.stringify([
        p.clientApi,
        p.client,
        p.styles || [],
        this.context.accessSignature?.(),
      ]);
    const wanted = new Map(
      manifests.filter((p) => p.enabled && p.client).map((p) => [p.name, p]),
    );
    for (const [name, entry] of this.loaded) {
      if (!wanted.has(name) || entry.signature !== signature(wanted.get(name)))
        await this.dispose(name);
    }
    for (const [name, manifest] of wanted) {
      if (this.loaded.has(name)) continue;
      const cleanups = [];
      const entry = { signature: signature(manifest), cleanups };
      try {
        if (manifest.clientApi !== 2)
          throw new Error("该插件需要更新到 Vue 客户端版本");
        for (const href of manifest.styles || [])
          cleanups.push(await this.loadStyle(href));
        const mod = await this.importModule(manifest.client);
        if (typeof mod.default !== "function")
          throw new Error("插件未导出客户端初始化函数");
        const pages = new Map();
        let active = true;
        const removePage = (id) => {
          const key = id.startsWith(`${name}:`)
            ? id.slice(name.length + 1)
            : id;
          const callbacks = pages.get(key);
          if (!callbacks) return false;
          pages.delete(key);
          for (const cleanup of callbacks.reverse()) cleanup();
          return true;
        };
        cleanups.push(() => {
          active = false;
          for (const id of [...pages.keys()]) removePage(id);
        });
        const register = (kind, definition, bucket = cleanups) => {
          if (!active) throw new Error("插件已停用");
          if (!definition.id || (kind !== "sidebar" && !definition.component))
            throw new Error("插件组件注册参数不完整");
          if (kind === "initSteps" && (!definition.title || !Array.isArray(definition.requires) || !definition.requires.length ||
            definition.requires.some(id => typeof id !== 'string' || !id.startsWith(name + '.'))))
            throw new Error(`初始化步骤必须声明本插件的操作权限: ${name}:${definition.id}`);
          if (kind !== "sidebar" && kind !== "initSteps" && this.context.canFeature) {
            if (!definition.feature)
              throw new Error(`组件未声明权限: ${name}:${definition.id}`);
            if (!this.context.canFeature(definition.feature))
              return `${name}:${definition.id}`;
          }
          const key = definition.sharedKey || `${name}:${definition.id}`;
          if (
            this.registry[kind].some(
              (item) =>
                item.key === key &&
                (!definition.sharedKey || item.owner === name),
            )
          )
            throw new Error(`重复注册: ${key}`);
          if (
            kind === "pages" &&
            this.registry.pages.some((item) => item.path === definition.path)
          )
            throw new Error(`重复页面路径: ${definition.path}`);
          const value =
            kind === "sidebar"
              ? sidebarDefinition(name, definition)
              : { ...definition, key, owner: name };
          this.registry[kind].push(value);
          bucket.push(() => {
            const i = this.registry[kind].indexOf(value);
            if (i >= 0) this.registry[kind].splice(i, 1);
          });
          if (kind === "pages" && this.context.addRoute)
            bucket.push(this.context.addRoute(value));
          if (kind === "pages") {
            const entry = pageSidebar(value);
            if (entry)
              register("sidebar", { ...entry, page: value.key }, bucket);
          }
          return value.key;
        };
        const group = (definition, shared = false) => {
          if (definition.parent != null)
            throw new Error("分组不能放入其他分组");
          if (shared && !/^shared:[a-zA-Z0-9_-]+$/.test(definition.key || ""))
            throw new Error("公共分组标识无效");
          if (
            shared &&
            this.registry.sidebar.some(
              (item) => item.key === definition.key && item.owner === name,
            )
          )
            return definition.key;
          const more = definition.key === "shared:more-plugins";
          return register("sidebar", {
            order: NAV_ORDER.AFTER_BASE,
            ...definition,
            ...(more
              ? {
                  title: "更多插件",
                  icon: "builtin:layers",
                  order: NAV_ORDER.MORE_PLUGINS,
                }
              : {}),
            id: shared ? definition.key.split(":")[1] : definition.id,
            sharedKey: shared ? definition.key : undefined,
            type: "group",
            section: "server",
          });
        };
        const cleanup = await mod.default({
          ...this.context,
          page: (definition) => {
            const bucket = [];
            try {
              const key = register("pages", definition, bucket);
              if (bucket.length) pages.set(definition.id, bucket);
              return key;
            } catch (error) {
              for (const cleanup of bucket.reverse()) cleanup();
              throw error;
            }
          },
          removePage,
          sidebar: (definition) => register("sidebar", definition),
          navigation: {
            group: (definition) => group(definition),
            ensureGroup: (definition) => group(definition, true),
            link: (definition) =>
              register("sidebar", {
                order: 100,
                ...definition,
                title:
                  definition.title ||
                  this.registry.pages.find(
                    (page) =>
                      page.key ===
                      (definition.page.includes(":")
                        ? definition.page
                        : `${name}:${definition.page}`),
                  )?.title ||
                  definition.id,
                type: "link",
                section: "server",
              }),
          },
          playerSection: (definition) => register("sections", definition),
          playerColumn: (definition) => register("columns", definition),
          overviewPanel: (definition) => register("overviewPanels", definition),
          initStep: (definition) => register("initSteps", definition),
          onDispose: (fn) => cleanups.push(fn),
        });
        if (typeof cleanup === "function") cleanups.push(cleanup);
        this.loaded.set(name, entry);
      } catch (error) {
        await this.beforeDispose(name);
        for (const fn of cleanups.reverse()) {
          try {
            await fn();
          } catch {}
        }
        this.onError(name, error);
      }
    }
  }

  async dispose(name) {
    const entry = this.loaded.get(name);
    if (!entry) return;
    await this.beforeDispose(name);
    for (const cleanup of entry.cleanups.reverse()) {
      try {
        await cleanup();
      } catch (error) {
        this.onError(name, error);
      }
    }
    this.loaded.delete(name);
  }

  clear() {
    return this.sync([]);
  }
}

export function createStyleLoader(document) {
  const styles = new Map();
  return async (href) => {
    let entry = styles.get(href);
    if (!entry) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      const ready = new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("插件样式加载超时")),
          15000,
        );
        link.onload = () => {
          clearTimeout(timer);
          resolve();
        };
        link.onerror = () => {
          clearTimeout(timer);
          reject(new Error("插件样式加载失败"));
        };
      });
      entry = { link, ready, count: 0 };
      styles.set(href, entry);
      document.head.append(link);
    }
    entry.count++;
    try {
      await entry.ready;
    } catch (error) {
      if (--entry.count === 0) {
        entry.link.remove();
        styles.delete(href);
      }
      throw error;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--entry.count === 0) {
        entry.link.remove();
        styles.delete(href);
      }
    };
  };
}
