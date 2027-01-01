import { createBanFixtures } from "./fixtures.js";
import { emptyLayout } from "../../web/navigation-model.js";
import { createScenarioFixtures } from './player-scenario-fixtures.js';
import { serveDemo } from "./showcase-data.js";

// This module is loaded only by the loopback preview entry, never the production app.
export function installLocalPreviewApi({ playersPreview = false, overviewPreview = false, showcase = false, auditPreview = false } = {}) {
  const multiIp = !showcase && !playersPreview && !auditPreview;
  const fixtures = createBanFixtures({ multiIp });
  const playerFixtures = createScenarioFixtures();
  const calls = [];
  const originalFetch = window.fetch.bind(window);
  const features = Object.fromEntries(
    [
      "web:overview",
      "accounts:self",
      "base:terminal",
      "base:players",
      "base:player-detail",
      "base:groups",
      "base:bans",
      "base:duplicateips",
    ].map((id) => [id, true]),
  );
  const actions = Object.fromEntries(
    ["base.post.base.bans.duration", "base.get.base.bans.entries", "base.get.base.players.unban", 'base.post.base.players.session.action', 'base.post.base.players.session.login',
      'dimensions.player-sessions.read', 'dimensions.player-sessions.action', 'dimensions.player-sessions.login', 'dimensions.player-sessions.unban'].map((id) => [
      id,
      true,
    ]),
  );
  const servers = [
    {
      id: "preview-a",
      name: "本地预览服 · 示例数据",
      connected: true,
      enabled: true,
    },
    {
      id: "preview-b",
      name: "空记录预览服 · 示例数据",
      connected: true,
      enabled: true,
    },
  ];
  const demoPlayers = ["Amber", "Nightingale", "Moss", "Rin", "Aster", "Kiwi", "Fern", "Luna", "Ember", "Atlas", "Iris", "Jade"];
  if (overviewPreview) {
    features["web:servers"] = true;
    actions["online-stats.get.online.stats.ranking.stats"] = true;
    actions["online-stats.get.online.stats.hourly"] = true;
  }
  const historyPreview = auditPreview && import.meta.env.AUDIT_HISTORY
  if (historyPreview) {
    for (const key of Object.keys(features)) delete features[key]
    for (const key of Object.keys(actions)) delete actions[key]
    features["base:audit"] = true
    servers.splice(0, servers.length, { id: "history", name: "本机历史日志", connected: false, enabled: true })
    document.title = "TSWeb · 历史审计只读预览"
  } else if (auditPreview) {
    features["base:audit"] = true;
    servers[0].name = "星落开荒服";
    servers[1].name = "浮空建筑服";
    servers.push({ id: "preview-c", name: "旅人大厅", connected: true, enabled: true });
  }
  localStorage.setItem("tsweb_token", "local-preview-only");
  if (!servers.some((s) => s.id === localStorage.getItem("tsweb_server")))
    localStorage.setItem("tsweb_server", servers[0].id);
  const json = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  window.fetch = async (input, options = {}) => {
    const url = new URL(
      typeof input === "string" || input instanceof URL ? input : input.url,
      location.origin,
    );
    if (url.origin !== location.origin)
      throw new Error("本地预览不连接外部服务");
    if (!url.pathname.startsWith("/api/")) return originalFetch(input, options);
    if (auditPreview && ["/api/base/audit/logs", "/api/base/audit/stats"].includes(url.pathname)) return originalFetch(input, options);
    const request = input instanceof Request ? input : null;
    const headers = new Headers(options.headers || request?.headers);
    const serverId =
      headers.get("x-server-id") || localStorage.getItem("tsweb_server");
    const populated = overviewPreview && serverId === servers[0].id;
    const method = options.method || request?.method || "GET";
    const signal = options.signal || request?.signal;
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    calls.push({ path: url.pathname, query: url.search, method, serverId });
    if (url.pathname === '/api/base/chat') {
      const messages = populated ? ['<Amber> 大家好！', '<Moss> 有人一起探索地下丛林吗？'] : [];
      const after = Number(url.searchParams.get('after')) || 0;
      return json({ epoch: serverId, cursor: messages.length, messages: messages.slice(after).map(text => ({ time: Date.now(), text })) });
    }
    if (showcase) {
      const handled = serveDemo({
        url, method, serverId, json, fixtures,
        body: () => JSON.parse(options.body || "{}"),
      });
      if (handled) return handled;
    }
    switch (url.pathname) {
      case "/api/setup/check":
        return json({ hasAccounts: true });
      case "/api/me":
        return json({ username: historyPreview ? "只读预览" : "本地预览", usergroup: "superadmin" });
      case "/api/servers":
        return json({ servers });
      case "/api/ui/context": {
        const body = JSON.parse(options.body || "{}");
        return json({
          schema: 1,
          revision: "local-preview",
          serverId: body.serverId || "",
          features,
          actions,
        });
      }
      case "/api/web/sidebar":
        return json(emptyLayout());
      case "/api/plugins":
        return json({
          plugins: [
            {
              name: "base",
              enabled: true,
              clientApi: 2,
              client: auditPreview ? "/audit-plugin.js" : showcase
                ? new URL("./showcase-plugin.js", import.meta.url).pathname
                : new URL("../ui/index.js", import.meta.url).pathname,
              styles: [],
            },
            ...(showcase ? [{
              name: "qq-bind",
              enabled: true,
              clientApi: 2,
              client: new URL("./showcase-qq.js", import.meta.url).pathname,
              styles: [],
            }] : []),
          ],
        });
      case "/api/base/bans/list": {
        const bans = fixtures.list(serverId);
        return json({ bans, total: bans.length });
      }
      case "/api/base/bans/entries":
        if (
          url.searchParams.get("scope") !== "all" ||
          url.searchParams.get("afterBan") !== "true"
        )
          return json({ error: "预览仅支持全部玩家的封禁后记录" }, 400);
        return json(
          fixtures.entries(serverId, Number(url.searchParams.get("page")) || 1),
        );
      case "/api/base/bans/duration": {
        const result = fixtures.changeDuration(JSON.parse(options.body));
        return json(result, result.error ? 409 : 200);
      }
      case "/api/base/players/unban":
        return json(fixtures.unban(url.searchParams.get("ticket")));
      case "/api/base/players/unverified":
        if (playerFixtures.mode === 'error') return json({ error: '演示接口暂时不可用，请重试' }, 503);
        return json({ players: playersPreview ? playerFixtures.unverified(serverId) : [] });
      case '/api/dimensions/player-sessions':
        if (playerFixtures.mode === 'error') return json({ error: '演示入口接口暂时不可用，请重试' }, 503);
        return json(playersPreview ? playerFixtures.ingress(serverId) : { players: [], bans: [] });
      case '/api/base/players/session-action':
      case '/api/base/players/session-login':
      case '/api/dimensions/player-sessions/action':
      case '/api/dimensions/player-sessions/login':
        try {
          if (method !== 'POST') return json({ error: '请使用 POST' }, 405);
          return json(playerFixtures.action(JSON.parse(options.body || '{}'), url.pathname.endsWith('login'), url.pathname.startsWith('/api/dimensions') ? 'dimensions' : 'game'));
        } catch (error) { return json({ error: error.message }, 409); }
      case '/api/dimensions/player-sessions/unban':
        try { return json(playerFixtures.unban(JSON.parse(options.body || '{}').id)); }
        catch (error) { return json({ error: error.message }, 409); }
      case "/api/base/players/list":
        return json(playersPreview ? playerFixtures.list(url.searchParams, serverId) : { users: [], total: populated ? 248 : 0 });
      case "/api/online-stats/ranking-stats":
        return json({ total: populated ? 5 : 0, ranking: populated ? demoPlayers.slice(0, 5).map((name, index) => ({
          name, value: (5 - index) * (url.searchParams.get("type") === "online" ? 157 : 3),
        })) : [] });
      case "/api/online-stats/hourly":
        return json({ hours: populated ? [3, 2, 1, 1, 0, 2, 3, 5, 7, 6, 8, 9, 6, 8, 10, 9, 12, 10, 11, 12, 9, 7, 5, 4].map((count, hour) => ({
          hour_ts: hour, online_players: demoPlayers.slice(0, count),
        })) : [] });
      case "/api/base/worlds":
        return json({ ready: true, worlds: [] });
    }
    if (multiIp && serverId === "preview-a" && method === "GET" &&
        url.pathname === "/api/base/players/by-name/detail") {
      const username = url.searchParams.get("player");
      const ban = fixtures.list(serverId).find(row => row.identifier === "acc:" + username);
      if (ban) {
        const { player } = fixtures;
        const account = username === player.account.username ? player.account
          : { ...player.account, id: ban.ticket, username, uuid: "", knownIPs: [] };
        return json({ document: { ...player, account }, supportsTimedBan: true });
      }
    }
    if (playersPreview && /^\/api\/base\/players\/[^/]+$/.test(url.pathname)) {
      const document = playerFixtures.document(decodeURIComponent(url.pathname.split('/').at(-1)), serverId);
      if (method === 'GET' && document) return json({ document });
    }
    if (/^\/api\/servers\/[^/]+\/status$/.test(url.pathname))
      return json({ playercount: populated ? demoPlayers.length : 0, players: populated ? demoPlayers : [] });
    if (/^\/api\/servers\/[^/]+\/progress$/.test(url.pathname))
      return json({ Bosses: populated ? ["史莱姆王", "克苏鲁之眼", "蜂后", "骷髅王", "血肉墙", "双子魔眼", "世纪之花", "石巨人", "月亮领主"]
        .map((Name, index) => ({ Name, Downed: index < 6 })) : [] });
    if (/^\/api\/servers\/[^/]+\/console\/logs$/.test(url.pathname))
      return json({
        epoch: "local-preview",
        cursor: 1,
        logs:
          url.searchParams.get("after") === "0"
            ? [
                {
                  time: Date.now(),
                  message:
                    "本地预览：正式界面组件，示例数据；未连接游戏服务器。",
                },
              ]
            : [],
      });
    return json({ error: "本地预览未提供此接口：" + url.pathname }, 404);
  };
  window.banPreview = { calls, fixtureData: true, productionShell: true };
  return { calls, playerFixtures };
}
