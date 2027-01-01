function sameValue(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]))
  );
}

function patchServer(target, source, authoritative = false) {
  if (authoritative)
    for (const key of Object.keys(target))
      if (!Object.hasOwn(source, key)) delete target[key];
  for (const [key, value] of Object.entries(source))
    if (!sameValue(target[key], value)) target[key] = value;
}

// Writes and verification share the same array and server objects. Equal snapshots
// perform no reactive writes; backend ordering alone never moves existing tiles.
export function createServerListSync(state) {
  let revision = 0,
    holds = 0;
  function defer() {
    revision++;
    holds++;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      holds--;
      revision++;
    };
  }
  function upsert(server) {
    revision++;
    const existing = state.servers.find((item) => item.id === server.id);
    if (existing) patchServer(existing, server);
    else state.servers.push({ ...server });
  }
  function remove(id) {
    revision++;
    const index = state.servers.findIndex((server) => server.id === id);
    if (index >= 0) state.servers.splice(index, 1);
  }
  function reconcile(servers) {
    const incoming = new Map(servers.map((server) => [server.id, server]));
    for (let index = state.servers.length - 1; index >= 0; index--) {
      const server = state.servers[index],
        next = incoming.get(server.id);
      if (!next) state.servers.splice(index, 1);
      else {
        patchServer(server, next, true);
        incoming.delete(server.id);
      }
    }
    for (const server of incoming.values()) state.servers.push({ ...server });
  }
  return {
    defer,
    upsert,
    remove,
    reconcile,
    invalidate: () => {
      revision++;
    },
    begin: () => (holds ? null : ++revision),
    current: (request) => !holds && request === revision,
  };
}
