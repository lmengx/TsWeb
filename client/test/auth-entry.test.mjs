import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createHost } from "../host.js";

const dom = new JSDOM("", { url: "http://localhost/" });
globalThis.localStorage = dom.window.localStorage;
globalThis.document = dom.window.document;
const response = (data, status = 200) => ({
  status,
  ok: status < 400,
  json: async () => data,
});
function fixture(t) {
  localStorage.clear();
  const previous = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previous;
  });
  const routes = [],
    calls = [];
  const router = {
    currentRoute: {
      value: { fullPath: "/s/overview", meta: { feature: "web:overview" } },
    },
    replace: async (path) => {
      routes.push(path);
    },
  };
  const host = createHost(router);
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    if (url === "/api/auth/create-admin")
      return response({ token: "new-session" });
    if (url === "/api/me") return response({ username: "admin" });
    if (url === "/api/servers") return response({ servers: [] });
    if (url === "/api/ui/context")
      return response({
        schema: 1,
        serverId: "",
        features: { "web:servers": true, "accounts:self": true },
        actions: {},
      });
    if (url === "/api/plugins") return response({ plugins: [] });
    if (url === "/api/web/sidebar")
      return response({ revision: 1, entries: [] });
    return response({ hasAccounts: false });
  };
  return { host, routes, calls };
}

test("public setup calls omit stale credentials and server selection, including explicit headers", async (t) => {
  const { host, calls } = fixture(t);
  host.state.token = "expired-session";
  host.state.serverId = "deleted-server";
  await host.api("/api/setup/check", {
    anonymous: true,
    headers: { Authorization: "Bearer old", "x-server-id": "old" },
  });
  assert.equal(calls[0].options.headers.has("Authorization"), false);
  assert.equal(calls[0].options.headers.has("x-server-id"), false);
  assert.equal("anonymous" in calls[0].options, false);
});

test("new administrator uses the issued session and lands on server management without a server", async (t) => {
  const { host, calls, routes } = fixture(t);
  host.state.token = "expired-session";
  host.state.serverId = "deleted-server";
  await host.login("admin", "test-password", true);
  const create = calls.find((call) => call.url === "/api/auth/create-admin");
  assert.equal(create.options.headers.has("Authorization"), false);
  assert.equal(create.options.headers.has("x-server-id"), false);
  assert.equal(
    calls
      .find((call) => call.url === "/api/me")
      .options.headers.get("Authorization"),
    "Bearer new-session",
  );
  assert.equal(host.state.user.username, "admin");
  assert.equal(host.state.serverId, "");
  assert.equal(routes.at(-1), "/b/servers");
});

test("retrying panel entry after account creation does not create a second administrator", async (t) => {
  const { host, calls, routes } = fixture(t);
  const fetch = globalThis.fetch;
  let fail = true;
  globalThis.fetch = async (url, options) => {
    if (url === "/api/servers" && fail) {
      fail = false;
      return response({ error: "temporary unavailable" }, 503);
    }
    return fetch(url, options);
  };
  await assert.rejects(
    host.login("admin", "test-password", true),
    (error) => error.authenticated && error.accountCreated,
  );
  assert.equal(host.state.token, "new-session");
  await host.resumeLogin();
  assert.equal(
    calls.filter((call) => call.url === "/api/auth/create-admin").length,
    1,
  );
  assert.equal(routes.at(-1), "/b/servers");
});

test("a rejected initial restore clears the stale token even before user state exists", async (t) => {
  const { host } = fixture(t);
  host.state.token = "expired-session";
  localStorage.setItem("tsweb_token", "expired-session");
  globalThis.fetch = async () =>
    response({ error: "会话无效，请重新登录" }, 401);
  await assert.rejects(host.restore(), (error) => error.status === 401);
  assert.equal(host.state.token, "");
  assert.equal(localStorage.getItem("tsweb_token"), null);
  assert.equal(host.state.user, null);
});

test("restoring a valid backend deep link keeps it even before the first server is added", async (t) => {
  const { routes } = fixture(t);
  const router = {
    currentRoute: {
      value: {
        path: "/b/accounts",
        fullPath: "/b/accounts",
        meta: { feature: "accounts:self" },
      },
    },
    replace: async (target) => {
      routes.push(target);
    },
  };
  const linkedHost = createHost(router);
  linkedHost.state.token = "valid-session";
  await linkedHost.resumeLogin();
  assert.equal(routes.at(-1), "/b/accounts");
  assert.equal(routes.includes("/b/servers"), false);
});
