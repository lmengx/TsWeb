const PALETTES = [
  ["#8748ff", "#8295ff", "#007aff"],
  ["#ff7635", "#ffe3a1", "#39e9c5"],
  ["#ea5799", "#c48bfa", "#6656ed"],
  ["#107e91", "#62d8be", "#b1e8c4"],
  ["#2d69ec", "#73c5fc", "#98e5ee"],
  ["#b56a32", "#f3b86e", "#f3deae"],
  ["#a03554", "#eb8391", "#f7c0a4"],
  ["#397738", "#9fc86c", "#d2e6a0"],
  ["#54328c", "#a47bb9", "#e6b8d6"],
  ["#277bba", "#62c6cf", "#ace9d5"],
  ["#b49228", "#e5cf78", "#f1e5b6"],
  ["#526c90", "#91acc9", "#c2dce1"],
];
const KEYS = ["--card-start", "--card-mid", "--card-end"];
const STORAGE_KEY = "tsweb_server_card_colours_v1";
const styleOf = (index) =>
  Object.fromEntries(KEYS.map((key, i) => [key, PALETTES[index][i]]));
function hashId(id) {
  let hash = 2166136261;
  for (const char of String(id))
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return ((hash ^ (hash >>> 16)) >>> 0) % PALETTES.length;
}
function colourDistance(a, b) {
  const rgb = (hex) =>
    [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
  return rgb(a).reduce((sum, value, i) => sum + (value - rgb(b)[i]) ** 2, 0);
}
export function createServerColourRegistry(storage, random = Math.random) {
  const assignments = new Map();
  try {
    for (const [id, value] of Object.entries(
      JSON.parse(storage?.getItem(STORAGE_KEY) || "{}"),
    ))
      if (Number.isInteger(value) && value >= 0 && value < PALETTES.length)
        assignments.set(id, value);
  } catch {
    /* Colour preferences must never prevent the server list from opening. */
  }
  function persist() {
    try {
      storage?.setItem(
        STORAGE_KEY,
        JSON.stringify(Object.fromEntries([...assignments].slice(-512))),
      );
    } catch {
      /* Optional browser storage. */
    }
  }
  function sync(servers) {
    const usage = new Array(PALETTES.length).fill(0),
      result = new Map();
    // Keep previously assigned identities first, including a newly reserved colour.
    const ordered = [...servers].sort(
      (a, b) =>
        Number(assignments.has(String(b.id))) -
        Number(assignments.has(String(a.id))),
    );
    for (const server of ordered) {
      const id = String(server.id);
      let index = assignments.get(id);
      if (index === undefined) {
        const preferred = hashId(id),
          minimum = Math.min(...usage);
        index =
          usage[preferred] === minimum ? preferred : usage.indexOf(minimum);
        assignments.set(id, index);
      }
      usage[index]++;
      result.set(server.id, styleOf(index));
    }
    persist();
    return result;
  }
  function pick(used) {
    const usage = PALETTES.map(
      (_, index) => used.filter((value) => value === index).length,
    );
    const minimum = Math.min(...usage);
    const candidates = PALETTES.map((_, index) => index).filter(
      (index) => usage[index] === minimum,
    );
    const scores = candidates.map((index) => ({
      index,
      score: used.length
        ? Math.min(
            ...used.map((value) =>
              colourDistance(PALETTES[index][0], PALETTES[value][0]),
            ),
          )
        : 0,
    }));
    scores.sort((a, b) => b.score - a.score);
    // Prefer the most visually distinct unused options, with some variation on reopening.
    const shortlist = scores.slice(0, Math.min(3, scores.length));
    return shortlist[Math.floor(random() * shortlist.length)].index;
  }
  function chooseMany(servers, count = 4) {
    sync(servers);
    const used = servers.map((server) => assignments.get(String(server.id)));
    return Array.from({ length: count }, () => {
      const index = pick(used);
      used.push(index);
      return styleOf(index);
    });
  }
  function choose(servers) {
    return chooseMany(servers, 1)[0];
  }
  function reserve(id, colours) {
    const index = PALETTES.findIndex((palette) =>
      KEYS.every((key, i) => colours?.[key] === palette[i]),
    );
    if (index < 0) return;
    assignments.set(String(id), index);
    persist();
  }
  function get(id) {
    return styleOf(assignments.get(String(id)) ?? hashId(id));
  }
  return { sync, choose, chooseMany, reserve, get };
}
let registry;
export function serverColours() {
  if (!registry) {
    let storage;
    try {
      storage = window.localStorage;
    } catch {
      /* SSR and private browsing. */
    }
    registry = createServerColourRegistry(storage);
  }
  return registry;
}
