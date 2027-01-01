import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const fail = (message) => {
  throw Object.assign(new Error(message), { status: 409 });
};
const fingerprint = (data) => createHash("sha256").update(data).digest("hex");
export function archiveGroups(config, ids) {
  const groups = new Set(
    config.identity.enabled
      ? config.targets
          .filter((t) => ids.includes(t.serverId) && t.archiveGroupId)
          .map((t) => t.archiveGroupId)
      : [],
  );
  const members = config.targets.filter((t) => groups.has(t.archiveGroupId));
  if (members.some((t) => !ids.includes(t.serverId) || !t.enabled))
    fail("共享组重置需要选中全部成员并启用对应子服");
  return [...groups].sort();
}
export function protectArchives(previous, next, owner) {
  for (const lock of Object.values(previous.automationLocks || {})) {
    if (lock.id === owner) continue;
    const inGroup = (r) => lock.groups.includes(r.groupId);
    if (
      !isDeepStrictEqual(
        previous.archiveRows.filter(inGroup),
        next.archiveRows.filter(inGroup),
      )
    )
      fail("共享角色正在开档维护");
  }
}

export async function archiveOperation(
  coordinator,
  step,
  { id, ids, groups, prior },
) {
  const center = coordinator.center,
    service = coordinator.service;
  if (!/^[a-f0-9-]{36}$/.test(id)) fail("无效执行单");
  return service.serial(() =>
    center.serial(async () => {
      const active = center.state.automationLocks || {};
      const lock = active[id];
      if (!lock && (step === "release" || step === "restore")) return;
      const current = archiveGroups(service.state.config, ids);
      if (!isDeepStrictEqual(current, groups)) fail("共享组成员已变化");
      if (
        Object.values(active).some(
          (l) => l.id !== id && l.groups.some((g) => groups.includes(g)),
        )
      )
        fail("共享组已被其他任务占用");
      const next = structuredClone(center.state);
      next.automationLocks ||= {};
      const dir = path.join(path.dirname(center.file), "archive-backups");
      const file = path.join(dir, id + ".json");
      const relevant = (row) => groups.includes(row.groupId);
      const targets = service.state.config.targets
        .filter((t) => groups.includes(t.archiveGroupId))
        .map((t) => t.id);
      if (lock && (!isDeepStrictEqual(lock.groups, groups) ||
          !isDeepStrictEqual([...lock.targets].sort(), [...targets].sort())))
        fail("共享组与备份不符");
      const rowsOf = (bytes) => {
        const value = JSON.parse(bytes);
        if (!service.archiveFile) return value;
        if (value?.schema !== 2 || !isDeepStrictEqual(value.groups, groups) ||
            !Array.isArray(value.rows) || !value.rows.every(relevant))
          fail("共享档备份范围不符");
        return value.rows;
      };
      if (step === "backup") {
        if (lock) return;
        if (
          [...center.sessions.values()].some((s) =>
            targets.includes(s.targetId),
          )
        )
          fail("共享组仍有角色会话，请等待保存退出");
        const rows = next.archiveRows.filter(relevant);
        // Keep the group scope even when the snapshot has no characters.
        const data = JSON.stringify(service.archiveFile ? { schema: 2, groups, rows } : rows);
        if (service.archiveFile) await service.archiveFile('backup',id,data);
        else {
        await fs.mkdir(dir, { recursive: true });
        const handle = await fs.open(file + ".tmp", "w", 0o600);
        try {
          await handle.writeFile(data);
          await handle.sync();
        } finally {
          await handle.close();
        }
        await fs.rename(file + ".tmp", file);
        await fs.writeFile(file + ".sha256", fingerprint(data), {
          mode: 0o600,
        });
        }
        next.automationLocks[id] = {
          id,
          groups,
          targets,
          checksum: fingerprint(data),
          phase: "backed",
        };
      } else if (
        step === "apply" ||
        step === "restore" ||
        step === "historical"
      ) {
        if (!lock) fail("共享档缺少备份");
        const data = service.archiveFile ? await service.archiveFile('read',id) : await fs.readFile(file);
        if (fingerprint(data) !== lock.checksum) fail("共享档备份校验失败");
        next.archiveRows = next.archiveRows.filter((r) => !relevant(r));
        if (step === "restore") next.archiveRows.push(...rowsOf(data));
        if (step === "historical") {
          if (!/^[a-f0-9-]{36}$/.test(prior)) fail("历史备份编号无效");
          const source = path.join(dir, prior + ".json");
          const bytes = service.archiveFile ? await service.archiveFile('read',prior) : await fs.readFile(source);
          if (
            fingerprint(bytes) !==
            (service.archiveFile ? await service.archiveFile('digest',prior) : await fs.readFile(source + ".sha256", "utf8"))
          )
            fail("历史共享档备份损坏");
          const rows = rowsOf(bytes);
          if (!rows.every(relevant)) fail("共享档备份范围不符");
          next.archiveRows.push(...rows);
        }
        next.automationLocks[id].phase = step;
      } else if (step === "release") {
        delete next.automationLocks[id];
      } else fail("未知共享档动作");
      await center.commit(next, id);
    }),
  );
}
