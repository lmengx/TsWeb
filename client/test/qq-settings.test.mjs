import { test } from "node:test";
import assert from "node:assert/strict";
import { editableUpdates } from "../../plugins/qq-serve/bind/ui/settings.js";
import { defaultConfig, setByPath } from "../../plugins/qq-serve/bind/config.js";
test("QQ settings produce accepted writable paths and never replay masked tokens", () => {
  const config = defaultConfig();
  config.adapters["legacy-http"].token = "abc***xy（已设置）";
  config.servers.alpha = {
    syncCredentials: true,
    kickDuplicate: false,
  };
  const updates = editableUpdates(config);
  assert.equal(
    Object.keys(updates).some(
      (key) => key.includes("token") || key === "schema",
    ),
    false,
  );
  const target = defaultConfig();
  for (const [key, value] of Object.entries(updates))
    setByPath(target, key, value);
  assert.equal(target.servers.alpha.syncCredentials, true);
  assert.equal(target.servers.alpha.syncUuid, undefined);
  assert.equal(target.adapters["legacy-http"].token, "");
});
