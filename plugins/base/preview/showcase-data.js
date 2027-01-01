const storageKey = "tsweb_showcase_v1";

export const demoServers = [
  { id: "preview-a", name: "暮松原野", host: "pine.demo", port: 7777, connected: true, enabled: true, capacity: 32 },
  { id: "preview-b", name: "星屿工坊", host: "islands.demo", port: 7778, connected: true, enabled: true, capacity: 20 },
];

const names = ["Amber", "Nightingale", "Moss", "Rin", "Aster", "Kiwi", "Fern", "Luna", "Ember", "Atlas", "Iris", "Jade", "暮色旅人", "像素旅人", "远岸", "Arch_32", "小岛", "Stonewalker", "Cloud_Arc", "Luna_07", "NorthWind", "River_02"];
const additionalPlayers = ["微光拾荒者", "远山"];
const bossNames = ["史莱姆王", "克苏鲁之眼", "蜂后", "骷髅王", "血肉墙", "双子魔眼", "世纪之花", "石巨人", "月亮领主"];

function initialWorld(server, index) {
  const worldPlayers = index === 0 ? names : [...names.slice(0, 5), ...names.slice(12)];
  return {
    server,
    defeated: index === 0 ? 6 : 3,
    message: index === 0 ? "欢迎来到暮松原野。" : "欢迎来到星屿工坊。",
    groups: [
      { name: "玩家", permissions: "聊天、传送" },
      { name: "向导", permissions: "聊天、传送、邀请玩家" },
      { name: "管理员", permissions: "管理玩家、管理世界、封禁" },
    ],
    players: worldPlayers.map((name, i) => ({
      name,
      group: i < 2 ? "向导" : "玩家",
      online: i < (index === 0 ? 12 : 5),
      qq: i % 3 !== 2,
      minutes: Math.max(30, 785 - i * 31),
      deaths: (i * 5) % 23,
      fishing: (i * 3) % 14,
    })),
    released: [],
    logs: [],
  };
}

const defaults = {
  worlds: Object.fromEntries(demoServers.map((server, index) => [server.id, initialWorld(server, index)])),
  account: { username: "演示管理员", label: "值班管理员", usergroup: "superadmin" },
};

export function readDemo() {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey)) || structuredClone(defaults);
    for (const world of Object.values(data.worlds)) {
      for (const name of additionalPlayers) {
        if (world.players.some(player => player.name === name)) continue;
        world.players.push({ name, group: world.groups[0].name, online: false, qq: false, minutes: 42, deaths: 1, fishing: 0 });
      }
    }
    return data;
  } catch {
    return structuredClone(defaults);
  }
}

export function updateDemo(edit) {
  const data = readDemo();
  edit(data);
  localStorage.setItem(storageKey, JSON.stringify(data));
  return data;
}

function commandOutput(command, world, online) {
  if (command === "help") return ["help  查看命令", "players  查看在线玩家", "status  查看服务器状态", "say <消息>  写入服务器公告"];
  if (command === "players") return `在线 ${online.length} 人：${online.join("、") || "暂无玩家"}`;
  if (command === "status") return `${world.server.name} · 在线 ${online.length}/${world.server.capacity} · 已击败 ${world.defeated} 个 Boss`;
}

export function serveDemo({ url, method, serverId, json, body, fixtures }) {
  const data = readDemo();
  const world = data.worlds[serverId] || Object.values(data.worlds)[0];
  const online = world.players.filter(player => player.online).map(player => player.name);
  const path = url.pathname;
  if (path === "/api/me") return json(data.account);
  if (path === "/api/servers") return json({ servers: Object.values(data.worlds).map(({ server }) => server) });
  if (path === "/api/base/players/list") return json({ users: world.players, total: world.players.length });
  if (path === "/api/qq-bind/list") return json({ total: world.players.filter(player => player.qq).length });
  if (path === "/api/online-stats/ranking-stats") {
    const fields = { online: "minutes", deaths: "deaths", fishing: "fishing" };
    const field = fields[url.searchParams.get("type")] || fields.online;
    const size = Number(url.searchParams.get("pageSize")) || 5;
    const offset = ((Number(url.searchParams.get("page")) || 1) - 1) * size;
    const ranking = world.players.map(player => ({ name: player.name, value: player[field] }));
    ranking.sort((left, right) => right.value - left.value);
    return json({ total: ranking.length, ranking: ranking.slice(offset, offset + size) });
  }
  if (path === "/api/online-stats/hourly") {
    const date = url.searchParams.get("date") || "";
    const day = Number(date.slice(-2));
    const weights = [3, 2, 1, 1, 0, 2, 3, 5, 7, 6, 8, 9, 6, 8, 10, 9, 12, 10, 11, 12, 9, 7, 5, 4];
    return json({ hours: weights.map((count, hour) => ({
      hour_ts: hour,
      online_players: online.slice(0, Math.max(0, Math.round((count + day % 3 - 1) * online.length / 12))),
    })) });
  }
  if (path === "/api/base/bans/list" || path === "/api/base/bans/entries") {
    const source = "preview-a";
    if (path.endsWith("/entries")) {
      const result = fixtures.entries(source, Number(url.searchParams.get("page")) || 1, world.released);
      for (const row of result.entries) {
        if (row.outcome === "entered") row.outcome = "blocked";
      }
      return json(result);
    }
    const bans = fixtures.list(source, world.released);
    return json({ bans, total: bans.length });
  }
  if (path === "/api/base/players/unban") {
    const ticket = url.searchParams.get("ticket");
    updateDemo(next => { next.worlds[world.server.id].released.push(String(ticket)); });
    return json({ ok: true });
  }
  if (path.endsWith("/status")) return json({ players: online, playercount: online.length });
  if (path.endsWith("/progress")) {
    return json({ Bosses: bossNames.map((Name, index) => ({ Name, Downed: index < world.defeated })) });
  }
  if (path.endsWith("/console/logs")) {
    const logs = [
      { time: Date.now(), message: `${world.server.name}已启动，当前在线 ${online.length} 人。` },
      { time: Date.now(), message: `欢迎语：${world.message}` },
      ...world.logs,
    ];
    const after = Number(url.searchParams.get("after")) || 0;
    const lines = logs.slice(after);
    if (!after) {
      for (const command of ["status", "players", "help"]) {
        lines.push(
          { example: true, command, segments: [{ t: "❯ " + command, c: "var(--accent)" }] },
          ...[commandOutput(command, world, online)].flat().map(text => ({ example: true, text })),
        );
      }
    }
    return json({ epoch: world.server.id, cursor: logs.length, logs: lines });
  }
  if (path.endsWith("/command") && method === "POST") {
    const raw = String(body().cmd || "");
    const command = raw.trim().replace(/^\//, "");
    const response = commandOutput(command, world, online);
    if (response) return json({ response });
    const message = command.match(/^say\s+(.+)$/)?.[1];
    if (!message) return json({ response: "输入 help 查看命令。可用命令为 players、status 和 say <消息>。" });
    updateDemo(next => {
      next.worlds[world.server.id].logs.push({ time: Date.now(), message: `[公告] ${message}` });
    });
    return json({ response: "公告已加入服务器日志。" });
  }
}
