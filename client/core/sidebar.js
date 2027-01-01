import { normalizeLayout } from "../../plugins/web/navigation-model.js";
export { normalizeLayout } from "../../plugins/web/navigation-model.js";
// Navigation metadata is independent of route registration and API permissions.
export const qualify = (owner, id) =>
  id.includes(":") ? id : `${owner}:${id}`;

export function sidebarDefinition(owner, definition) {
  const reference = (value) =>
    typeof value === "string" &&
    /^[a-zA-Z0-9_-]+(?::[a-zA-Z0-9_-]+)?$/.test(value);
  if (
    !definition ||
    typeof definition.id !== "string" ||
    !/^[a-zA-Z0-9_-]+$/.test(definition.id) ||
    !definition.title ||
    !["server", "backend"].includes(definition.section) ||
    !["link", "group"].includes(definition.type) ||
    (definition.sharedKey !== undefined &&
      (definition.type !== "group" ||
        !/^shared:[a-zA-Z0-9_-]+$/.test(definition.sharedKey))) ||
    (definition.type === "link" && !reference(definition.page)) ||
    (definition.parent != null && !reference(definition.parent)) ||
    (definition.order !== undefined && !Number.isFinite(definition.order)) ||
    (definition.defaultVisible !== undefined &&
      typeof definition.defaultVisible !== "boolean") ||
    (definition.defaultOpen !== undefined &&
      typeof definition.defaultOpen !== "boolean")
  )
    throw new Error("侧边栏注册参数不完整或无效");
  return {
    ...definition,
    owner,
    key: definition.sharedKey || qualify(owner, definition.id),
    page: definition.page ? qualify(owner, definition.page) : undefined,
    parent: definition.parent ? qualify(owner, definition.parent) : undefined,
    defaultVisible: definition.defaultVisible !== false,
    order: definition.order ?? 0,
  };
}

export function pageSidebar(page) {
  if (page.sidebar === false || page.navId || /:[^/]+|\*/.test(page.path || ""))
    return null;
  return sidebarDefinition(page.owner || "host", {
    title: page.title || page.id,
    icon: page.icon,
    defaultVisible: !page.hidden,
    ...page.sidebar,
    id: page.id,
    section: page.section || "server",
    type: "link",
    page: page.key || page.id,
  });
}

export function collectSidebar(pages, registrations = []) {
  // Shared group metadata is deterministic regardless of plugin loading order.
  const entries = [];
  for (const entry of [...registrations].sort((a, b) =>
    a.owner.localeCompare(b.owner),
  )) {
    if (!entries.some((existing) => existing.key === entry.key))
      entries.push(entry);
  }
  for (const page of pages) {
    if (
      !entries.some((entry) => entry.key === (page.key || `host:${page.id}`))
    ) {
      const entry = pageSidebar(page);
      if (entry) entries.push(entry);
    }
  }
  return entries;
}

// Missing parents fall back to the root. Resolve cycles before rendering so
// arbitrary load order and plugin removal cannot produce recursive Vue trees.
export function sidebarTree(
  entries,
  pages,
  config = {},
  canView = () => true,
  showAll = false,
) {
  const layout = normalizeLayout(config);
  const pageByKey = new Map(
    pages.map((page) => [page.key || `host:${page.id}`, page]),
  );
  const defaults = collectSidebar(pages, entries);
  const custom = Object.entries(layout.nodes).map(([key, value]) => ({
    ...value,
    key,
    section: "server",
    defaultVisible: true,
    order: 100,
  }));
  // An administrator's own links may retain a shared group after its last
  // contributor is disabled. Plugin-owned missing parents still fall back to root.
  for (const item of [...custom, ...Object.values(layout.overrides)]) {
    if (
      item.parent?.startsWith("shared:") &&
      !defaults.some((entry) => entry.key === item.parent)
    ) {
      defaults.push({
        key: item.parent,
        type: "group",
        section: "server",
        title: item.parent === "shared:more-plugins" ? "更多插件" : item.parent,
        icon: "layers",
        order: 800,
      });
    }
  }
  const nodes = [...defaults, ...custom]
    .filter((entry) => {
      const target = pageByKey.get(entry.page);
      return entry.section === "backend"
        ? !entry.key.startsWith("custom:")
        : target?.section !== "backend";
    })
    .map((entry) => ({
      ...entry,
      title: entry.title || pageByKey.get(entry.page)?.title || entry.page,
      icon: entry.icon || pageByKey.get(entry.page)?.icon,
      ...(entry.section === "backend" ? {} : layout.overrides[entry.key]),
      children: [],
      visible:
        entry.section === "backend"
          ? entry.defaultVisible !== false
          : (layout.overrides[entry.key]?.visible ??
            entry.visible ??
            entry.defaultVisible ??
            true),
      order:
        entry.section === "backend"
          ? entry.order
          : (layout.overrides[entry.key]?.order ?? entry.order),
      route: pageByKey.get(entry.page),
    }));
  const byKey = new Map(nodes.map((node) => [node.key, node]));
  for (const node of nodes) {
    const parent = byKey.get(node.parent);
    node.parentKey =
      node.type === "link" &&
      parent?.type === "group" &&
      parent.section === node.section &&
      node.section !== "backend"
        ? parent.key
        : null;
  }
  const cyclic = new Set();
  for (const node of nodes) {
    const chain = [];
    let cursor = node;
    while (cursor) {
      const start = chain.indexOf(cursor.key);
      if (start >= 0) {
        chain.slice(start).forEach((key) => cyclic.add(key));
        break;
      }
      chain.push(cursor.key);
      cursor = byKey.get(cursor.parentKey);
    }
  }
  nodes.forEach((node) => {
    if (cyclic.has(node.key)) node.parentKey = null;
  });
  const roots = [];
  for (const node of nodes) {
    if (node.parentKey) byKey.get(node.parentKey).children.push(node);
    else roots.push(node);
  }
  const sort = (list) => {
    const order = layout.childrenOrder[list[0]?.parentKey || "$root"] || [];
    const position = (key) =>
      order.includes(key) ? order.indexOf(key) : Infinity;
    return list.sort((a, b) => {
      if (a.section !== b.section) return a.section === "server" ? -1 : 1;
      if (a.section === "backend" || b.section === "backend")
        return a.order - b.order || a.key.localeCompare(b.key);
      return (
        position(a.key) - position(b.key) ||
        a.order - b.order ||
        a.key.localeCompare(b.key)
      );
    });
  };
  function prune(list) {
    return sort(list).filter((node) => {
      node.children = prune(node.children);
      if (showAll) return true;
      if (!node.visible) return false;
      return node.type === "group"
        ? node.children.length > 0
        : node.route && canView(node.route);
    });
  }
  return prune(roots);
}

export function navigationPages(pages) {
  return pages.filter(
    (page) =>
      page.section !== "backend" &&
      !page.navId &&
      !/:[^/]+|\*/.test(page.path || ""),
  );
}

export function selectedSidebarKey(tree, pageKey, preferred = "") {
  const links = tree
    .flatMap((node) => (node.type === "group" ? node.children : [node]))
    .filter((node) => node.page === pageKey);
  return (
    links.find((node) => node.key === preferred)?.key || links[0]?.key || ""
  );
}

export function activeSidebarKey(page) {
  return page ? qualify(page.owner || "host", page.navId || page.id) : "";
}
