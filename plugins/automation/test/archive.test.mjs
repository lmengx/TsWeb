import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { DimensionCenter } from "../../dimensions/center.js";
import { archiveOperation } from "../../dimensions/automation-archives.js";

test("real center preserves accounts and fences shared writes across coordinator restarts and historical restores", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsweb-reset-center-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const config = {
    identity: { enabled: true },
    targets: [
      { id: "a", serverId: "A", enabled: true, archiveGroupId: "season" },
    ],
  };
  const c = {
    service: { serial: (f) => f(), state: { config } },
    center: new DimensionCenter(dir),
  };
  await c.center.init();
  const account = await c.center.create({ name: "ArchiveTest" });
  const login = await c.center.login(account.id, {
    sessionId: "before",
    uuid: "uuid",
    ip: "",
    targetId: "a",
  });
  const write = {
    sessionId: "before",
    fence: login.session.fence,
    revision: 0,
    data: { inventory: ["sword"] },
  };
  await c.center.saveArchive("season", account.id, write);
  const first = { id: randomUUID(), ids: ["A"], groups: ["season"] };
  await assert.rejects(archiveOperation(c, "backup", first));
  c.center.logout(account.id, "before");
  await archiveOperation(c, "backup", first);
  await c.center.close();
  c.center = new DimensionCenter(dir);
  await c.center.init();
  await assert.rejects(
    c.center.login(account.id, {
      sessionId: "new",
      uuid: "uuid",
      ip: "",
      targetId: "a",
    }),
    /维护/,
  );
  await archiveOperation(c, "apply", first);
  await assert.rejects(
    c.center.saveArchive("season", account.id, { ...write, revision: 1 }),
  );
  assert.equal(c.center.archive("season", account.id).data, null);
  await archiveOperation(c, "release", first);
  const next = { ...first, id: randomUUID(), prior: first.id };
  await archiveOperation(c, "backup", next);
  await archiveOperation(c, "historical", next);
  await archiveOperation(c, "release", next);
  assert.deepEqual(c.center.archive("season", account.id).data, write.data);
  assert.equal(c.center.find("ArchiveTest").id, account.id);
  await c.center.close();
});
