import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
const { check, hash, save, Transport } = await import(
  "./transport.js" + new URL(import.meta.url).search
);
const terminal = ["completed", "restored", "cancelled", "expired", "failed"];
const active = ["scheduled", "running", "opening", "recovering", "reopening"];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const actorOf = (u) => ({
  username: u.username,
  sessionVersion: u.sessionVersion,
  identityVersion: u.identityVersion,
});

export class Workflows {
  constructor(ctx, dir) {
    this.ctx = ctx;
    this.dir = dir;
    this.io = new Transport(dir, ctx);
    this.jobs = new Map();
    this.previews = new Map();
    this.running = new Map();
    this.controlling = new Set();
    this.storageBusy = new Set();
    this.queue = Promise.resolve();
    this.closed = false;
  }
  async init() {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    for (const entry of await fs.readdir(this.dir)) {
      if (!/^job-[a-f0-9-]+\.json$/.test(entry)) continue;
      const job = JSON.parse(
        await fs.readFile(path.join(this.dir, entry), "utf8"),
      );
      check(
        entry === "job-" + job.id + ".json" && Array.isArray(job.targets),
        "执行单损坏",
      );
      this.jobs.set(job.id, job);
    }
  }
  async persist(job, patch = {}) {
    const previous = job.status;
    const next = { ...job, ...patch, updated: Date.now() };
    await save(path.join(this.dir, "job-" + job.id + ".json"), next);
    Object.assign(job, next);
    this.jobs.set(job.id, job);
    if (job.auditId && job.status !== previous && (terminal.includes(job.status) || job.status === "held")) {
      // No replay of job steps on an audit failure. Persisted IDs survive a restart.
      try {
        const service = this.ctx.get?.("operationAudit");
        const state = job.status === "held" ? "pending" :
          ["expired", "failed"].includes(job.status) ? "failed" : "confirmed";
        const labels = { held: "暂停，等待处理", completed: "已完成", restored: "已恢复",
          cancelled: "已取消", expired: "预约过期", failed: "失败" };
        for (const ref of [job.auditId, job.controlAuditId].filter(Boolean)) {
          await service?.record({ operationId: ref, eventId: ref + "." + job.updated + "." + job.status,
            event: "automation.submit", origin: "worker", actor: job.operator || job.createdBy,
            target: job.id, serverId: job.source, state, note: "任务" + labels[job.status] + " · " + job.targets.length + " 台服务器",
            changes: [{ field: "job.status", label: "任务状态", before: previous, after: labels[job.status] }] });
        }
      } catch { console.warn("[automation] 任务已落盘，审计回执未确认，请勿重复执行"); }
    }
  }
  exclusive(fn) {
    const task = this.queue.then(fn);
    this.queue = task.catch(() => {});
    return task;
  }
  allowed(user, id, key = "automation.submit") {
    const access = this.ctx.auth.access,
      action = access.action(key);
    if (!action || !this.ctx.servers.getRaw(id)) return false;
    // 后端入口不依赖当前服权限投影，但每个任务成员仍须取得对应服授权。
    if (key.startsWith("automation."))
      return access.authorizeServer(user, action, id);
    return action.scope === "global"
      ? access.authorize(user, action)
      : access.authorizeServer(user, action, id);
  }
  canTask(user, id, kind) {
    // Sharing the submit endpoint cannot authorize a different job kind.
    if (!this.allowed(user, id, "automation.submit")) return false;
    if (kind === "rollback")
      return user.usergroup === "superadmin" && this.allowed(user, id, "automation.storage");
    if (kind !== "reset" && kind !== "backup") return false;
    const access = this.ctx.auth.access;
    return access.hasModule(user, access.module("automation." + kind), id) ||
      access.hasModule(user, access.module("automation.manage"), id);
  }
  permissions(user, id) {
    return {
      reset: this.canTask(user, id, "reset"),
      backup: this.canTask(user, id, "backup"),
      cloud: this.allowed(user, id, "automation.cloud"),
      storage: user.usergroup === "superadmin" && this.allowed(user, id, "automation.storage"),
    };
  }
  mayAccessJob(user, job) {
    return job.targets.every(t => this.canTask(user, t.id, job.kind));
  }
  async catalog() {
    const items = [],
      plugins = await this.ctx.plugins.list();
    this.ctx.emit("automation/actions", (item) => {
      // Both editions own the same stored action ID and are mutually exclusive.
      const plugin = plugins.find(
        (p) => p.enabled && (p.name === item.id.split(".")[0] ||
          (item.id === "dimensions.characters" && p.name === "dimensions-v2")),
      );
      if (plugin) items.push({ ...item, providerVersion: plugin.version });
    });
    check(
      new Set(items.map((i) => i.id)).size === items.length,
      "动作标识重复",
    );
    return items;
  }
  waitingForUpload(job) {
    return job.status === "scheduled" && job.due <= Date.now() &&
      job.targets.some(t => this.cloud?.running?.has(t.id));
  }
  summary(j) {
    return {
      id: j.id,
      status: j.status,
      kind: j.kind,
      due: j.due,
      updated: j.updated,
      actor: j.createdBy || j.actor.username,
      targets: j.targets.map((t) => ({
        id: t.id,
        old: t.old.worldName,
        world: t.new.worldName,
        backup: j.receipts?.["backup/" + t.id],
        removed: j.removed?.includes(t.id),
      })),
      step: this.waitingForUpload(j) ? "等待异地备份完成" : j.step,
      error: j.error,
      history: j.history,
      decision: j.decision,
    };
  }
  progress(user, id, key) {
    // Poll the in-memory journal only. A game server can be offline mid-job.
    const job = typeof key === "string" && this.jobs.get(key);
    check(job && job.targets.some(t => t.id === id) && this.mayAccessJob(user, job),
      "任务不存在或无权访问", 403);
    const transfer = this.cloud?.view(id, job).jobs.find(j => j.key === key);
    return {
      job: this.summary(job),
      upload: transfer ? { status: transfer.status, percent: transfer.percent } : null,
    };
  }
  async workspace(user, id) {
    check(this.allowed(user, id, "automation.workspace"), "请选择已授权的服务器", 403);
    const permissions = this.permissions(user, id);
    const jobs = [...this.jobs.values()]
      .filter(j => j.targets.some(t => t.id === id) && this.mayAccessJob(user, j))
      .sort((a, b) => b.updated - a.updated)
      .slice(0, 40)
      .map(j => this.summary(j));
    const visible = new Set(jobs.map(j => j.id));
    const servers = await Promise.all(
      (await this.ctx.servers.list())
        .filter((s) => s.enabled !== false && this.allowed(user, s.id, "automation.workspace"))
        .map(async (s) => {
          const rights = s.id === id ? permissions : this.permissions(user, s.id);
          let ready = false,
            detail = "",
            worldName = "";
          if (rights.reset || rights.backup) {
            try {
              const { facts, phase } = await this.io.call(s.id, "info");
              worldName = facts?.worldName || "";
              ready = !!facts?.nonce && !facts.closed;
              if (!ready) detail = phase === "fault" ? "等待恢复" : "维护中";
            } catch (e) {
              detail = e.message;
            }
          }
          // Only the server's backup policy is needed for the task preview.
          // Credentials and account details stay on the dedicated settings route.
          let cloud;
          if (this.cloud) {
            const { configured, automatic, resetOnly, bucket, jobs } = this.cloud.view(s.id);
            cloud = { configured, automatic, resetOnly };
            if (rights.cloud) cloud.bucket = bucket;
            if (s.id === id) cloud.jobs = jobs
              .filter(j => rights.storage || visible.has(j.key))
              .map(({ key, status, percent }) => ({ key, status, percent }));
          }
          return {
            id: s.id,
            permissions: rights,
            name: s.name || s.id,
            worldName,
            cloud,
            configured: ready,
            online: ready,
            detail,
          };
        }),
    );
    const actions = (permissions.reset ? await this.catalog() : [])
      .filter((a) => !a.access || this.allowed(user, id, a.access))
      .map(({ id, title }) => ({ id, title }));
    return {
      permissions,
      servers,
      actions,
      jobs,
      canConnect: permissions.storage,
      presets: permissions.reset ? await this.presets(user, id) : [],
    };
  }
  async storage(user, id, input) {
    await this.exclusive(() => {
      check(
        user.usergroup === "superadmin" &&
          this.allowed(user, id, "automation.storage"),
        "仅超级管理员可以管理备份目录",
        403,
      );
      check(
        [
          "inspect",
          "browse",
          "capacity",
          "save",
          "worker",
          "list",
          "verify",
          "protect",
          "delete",
        ].includes(input.action),
        "无效的备份操作",
        400,
      );
      check(
        ![...this.jobs.values()].some(
          (j) =>
            !terminal.includes(j.status) && j.targets.some((t) => t.id === id),
        ),
        "请先取消预约或完成进行中的任务",
      );
      check(!this.storageBusy.has(id), "本服正在处理备份");
      if (["save", "delete"].includes(input.action))
        check(!this.cloud?.running.has(id), "请等待本服异地备份结束再移动或删除快照");
      this.storageBusy.add(id);
    });
    try {
      const info = await this.io.call(id, "info");
      await this.bind(id, info.facts?.nonce);
      if (["save", "verify", "protect", "delete"].includes(input.action)) {
        for (const [token, plan] of this.previews) {
          if (plan.targets.some((t) => t.id === id))
            this.previews.delete(token);
        }
      }
      if (input.action === "worker")
        return {
          version: info.version,
          world: info.facts.worldName,
          library: true,
        };
      check(info.backupApi === 1, "请更新游戏服的开档插件");
      if (["list", "verify", "protect", "delete"].includes(input.action)) {
        check(info.version, "请先升级执行器");
        return await this.manageBackup(id, input);
      }
      const { action, folder, keep, migrate, revision } = input;
      return await this.io.call(id, "storage", {
        action,
        folder,
        keep,
        migrate,
        revision,
      });
    } finally {
      this.storageBusy.delete(id);
    }
  }
  async manageBackup(
    id,
    { action, key, revision, confirm, protected: pinned },
  ) {
    const job = this.jobs.get(key);
    const member = job?.targets.some((t) => t.id === id);
    if (action === "delete") {
      check(confirm === key && typeof key === "string", "删除确认无效");
      check(member, "找不到本服原始执行单，无法确认备份范围");
      check(job.targets.length === 1, "联合备份不能单独删除");
    }
    const result = await this.io.call(id, "storage", {
      action,
      key,
      revision,
      confirm,
      protected: pinned,
    });
    if (action === "list") {
      // Reconcile an explicit deletion if the relay lost its acknowledgement.
      // Never infer deletion from an unavailable disk or a missing index entry.
      const present = new Set(result.items.map((row) => row.key));
      for (const deleted of result.deleted || []) {
        const prior = this.jobs.get(deleted);
        if (
          !present.has(deleted) &&
          prior?.targets.length === 1 &&
          prior.targets[0].id === id &&
          !prior.removed?.includes(id)
        ) {
          await this.persist(prior, { removed: [id] });
        }
      }
      delete result.deleted;
      for (const row of result.items) {
        const prior = this.jobs.get(row.key);
        if (!prior?.targets.some((t) => t.id === id)) continue;
        const receipt = prior.receipts?.["backup/" + id];
        row.bytes ??= receipt?.bytes;
        row.files ??= receipt?.files;
        row.kind = prior.kind;
        row.members = prior.targets.length;
        row.restorable =
          prior.status === "completed" &&
          !prior.removed?.length &&
          !row.unavailable &&
          !row.failed;
      }
    } else if (action === "delete" && result.removed && member) {
      await this.persist(job, { removed: [id], updated: job.updated });
    }
    return result;
  }
  presetPath(user, id) {
    return path.join(
      this.dir,
      "presets-" + hash(JSON.stringify([user.username, id])) + ".json",
    );
  }
  async presets(user, id) {
    try {
      return JSON.parse(await fs.readFile(this.presetPath(user, id), "utf8"));
    } catch (e) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
  }
  savePreset(user, id, input) {
    return this.exclusive(async () => {
      check(this.allowed(user, id, "automation.preset"), "无权保存本服开档方案", 403);
      const name = String(input.name || "").trim();
      check(name.length > 0 && name.length <= 40, "方案名须为 1 至 40 字");
      const rows = (await this.presets(user, id)).filter(
        (p) => p.name !== name,
      );
      if (!input.remove) {
        const catalog = await this.catalog();
        check(
          rows.length < 20 &&
            Array.isArray(input.actions) &&
            input.actions.every((key) =>
              catalog.some(
                (a) =>
                  a.id === key &&
                  (!a.access || this.allowed(user, id, a.access)),
              ),
            ),
          "方案超限或动作不可用",
        );
        check(
          Number.isInteger(input.notice) &&
            input.notice >= 0 &&
            input.notice <= 1800,
          "倒计时无效",
        );
        rows.push({
          name,
          actions: [...new Set(input.actions)],
          notice: input.notice,
        });
      }
      await save(this.presetPath(user, id), rows);
      return { presets: rows };
    });
  }
  async bind(id, nonce) {
    const raw = this.ctx.servers.getRaw(id);
    check(raw && raw.enabled !== false, "目标服已停用");
    const response = await this.ctx.tshock.fetchFor(raw, "/data/automation/v2");
    check(
      response.ok && nonce && response.data?.nonce === nonce,
      "游戏实例不匹配，请重新预检",
    );
    return response.data;
  }
  dimensions() {
    return this.ctx.get("dimensionAccounts");
  }
  async preview(user, source, input) {
    check(["reset", "backup", "rollback"].includes(input.kind), "模板无效");
    check(this.canTask(user, source, input.kind), "目标服无权限", 403);
    check(
      Array.isArray(input.peers || []) && Array.isArray(input.actions || []),
      "计划参数无效",
    );
    const historical =
      input.kind === "rollback" ? this.jobs.get(input.prior) : null;
    if (input.kind === "rollback")
      check(
        historical?.status === "completed" &&
          !historical.removed?.length &&
          historical.targets.some((t) => t.id === source),
        "备份执行单不存在",
      );
    const ids = historical
      ? historical.targets.map((t) => t.id)
      : [...new Set([source, ...(input.peers || [])])];
    check(
      ids.length <= 16 &&
        ids.every((id) => typeof id === "string" && this.canTask(user, id, input.kind)),
      "目标服无权限",
      403,
    );
    check(
      !ids.some((id) => this.storageBusy.has(id)),
      "目标服正在处理备份设置",
    );
    const backup = input.kind !== "reset",
      selected = backup
        ? []
        : [...new Set(["base.world", ...(input.actions || [])])];
    const all = await this.catalog();
    const defs = selected.map((key) => {
      const a = all.find((v) => v.id === key);
      check(a, "动作已停用");
      return a;
    });
    const shared = selected.includes("dimensions.characters");
    let groups = shared ? this.dimensions()?.automationGroups(ids) : [];
    check(!shared || groups?.length, "未选中完整共享组");
    const notice = Number(input.notice ?? 60);
    check(
      Number.isInteger(notice) && notice >= 0 && notice <= 1800,
      "倒计时须为 0 至 1800 秒",
    );
    const targets = [];
    // Validate the whole selection before staging a map on any peer.
    check(ids.every(id => defs.every(a => !a.access || this.allowed(user, id, a.access))),
      "缺少业务动作权限", 403);
    for (const id of ids) {
      const info = await this.io.call(id, "info");
      check(!info.facts.closed, "目标服正在维护");
      await this.bind(id, info.facts.nonce);
      check(
        Boolean(this.dimensions()?.automationGroup?.(id)) ===
          Boolean(info.facts.shared),
        "维度中心与子服的角色存档模式不一致",
      );
      if (!backup) await this.io.transfer(source, id, input.sha);
      const actions = defs.filter(
        (a) =>
          !(shared && info.facts.shared && a.id === "base.characters") &&
          !(a.kind === "shared" && !info.facts.shared),
      );
      if (historical)
        check(
          historical.targets
            .find((t) => t.id === id)
            .actions.every(
              (a) => !a.access || this.allowed(user, id, a.access),
            ),
          "缺少原任务的业务权限",
          403,
        );
      const plan = await this.io.call(id, "preview", {
        sha: backup ? "" : input.sha,
        kind: input.kind,
        autoRestore: !backup && input.autoRestore === true,
        prior: historical?.id,
        actions,
      });
      check(plan.instance === info.facts.nonce, "预检期间游戏服发生变化");
      targets.push({ id, actions, ...plan });
    }
    if (shared)
      check(
        targets.some((t) => t.actions.some((a) => a.kind === "shared")),
        "共享角色提供者未就绪",
      );
    if (targets.some((t) => t.old.shared)) {
      groups = this.dimensions()?.automationGroups(ids);
      check(
        groups?.length &&
          ids.every((id) => this.allowed(user, id, "dimensions.archives.info")),
        "完整备份需要共享组管理权限和全部成员",
      );
    }
    if (historical)
      check(same(groups, historical.groups), "当前共享组与历史备份范围不符");
    const now = Date.now(),
      token = randomUUID();
    for (const [k, p] of this.previews)
      if (p.expires < now) this.previews.delete(k);
    check(this.previews.size < 250, "待确认计划过多");
    this.previews.set(token, {
      id: token,
      source,
      actor: actorOf(user),
      targets,
      groups,
      prior: historical?.id,
      sha: backup ? "" : input.sha,
      kind: input.kind,
      notice,
      autoRestore: !backup && input.autoRestore === true,
      expires: now + 600000,
    });
    return {
      token,
      targets: targets.map((t) => ({
        id: t.id,
        old: t.old.worldName,
        world: t.new.worldName,
        installVersion: t.new.installVersion,
        sourceVersion: t.new.version,
        counts: t.counts,
        bytes: t.bytes,
        storage: t.storage && {
          free: t.storage.free,
          keep: t.storage.keep,
          folder:
            user.usergroup === "superadmin" ? t.storage.folder : undefined,
        },
        reusedWorldId:
          input.kind === "reset" && t.old.worldId === t.new.worldId,
      })),
      groups,
    };
  }
  submit(user, source, input, auditId) {
    return this.exclusive(async () => {
      const plan = this.previews.get(input.token),
        prior = this.jobs.get(input.token);
      if (
        prior &&
        prior.source === source &&
        prior.actor.username === user.username
      ) {
        check(this.mayAccessJob(user, prior), "执行权限已撤销", 403);
        return this.summary(prior);
      }
      check(
        plan &&
          plan.source === source &&
          plan.actor.username === user.username &&
          plan.expires > Date.now(),
        "预检已过期",
      );
      check(this.mayAccessJob(user, plan), "执行权限已撤销", 403);
      const due = input.due == null ? Date.now() : Number(input.due);
      check(
        Number.isSafeInteger(due) &&
          due >= Date.now() - 5000 &&
          due <= Date.now() + 366 * 86400000,
        "预约时间无效",
      );
      check(
        ![...this.jobs.values()].some(
          (j) =>
            !terminal.includes(j.status) &&
            j.targets.some((t) => plan.targets.some((s) => s.id === t.id)),
        ),
        "目标服已有未完成任务",
      );
      if (plan.prior)
        check(!this.jobs.get(plan.prior)?.removed?.length, "原备份已清理");
      check(
        !plan.targets.some((t) => this.storageBusy.has(t.id)),
        "目标服正在处理备份设置",
      );
      await this.authorize(plan);
      const job = {
        ...plan,
        ...(auditId ? { auditId } : {}),
        due,
        createdBy: user.username,
        status: "scheduled",
        history: [],
        step: "等待执行",
        decision: "",
        error: "",
        reserved: [],
        receipts: {},
      };
      await this.persist(job);
      this.previews.delete(plan.id);
      return this.summary(job);
    });
  }
  async authorize(job) {
    const user = await this.ctx.auth.authenticateActor(job.actor),
      catalog = await this.catalog();
    for (const t of job.targets) {
      check(
        Boolean(this.dimensions()?.automationGroup?.(t.id)) ===
          Boolean(t.old.shared),
        "角色存档模式已变化",
      );
      check(this.canTask(user, t.id, job.kind), "执行权限已撤销", 403);
      for (const a of t.actions) {
        check(
          same(
            catalog.find((row) => row.id === a.id),
            a,
          ),
          "动作提供者或版本已变化",
        );
        check(
          !a.access || this.allowed(user, t.id, a.access),
          "业务权限已撤销",
          403,
        );
      }
    }
    if (job.groups.length)
      check(
        job.targets.every((t) =>
          this.allowed(user, t.id, "dimensions.archives.info"),
        ) &&
          same(
            this.dimensions()?.automationGroups(job.targets.map((t) => t.id)),
            job.groups,
          ),
        "共享组授权或成员已变化",
      );
    if (job.prior) {
      const history = this.jobs.get(job.prior);
      check(
        history &&
          history.targets.every((t) =>
            t.actions.every(
              (a) => !a.access || this.allowed(user, t.id, a.access),
            ),
          ),
        "缺少原任务的业务权限",
        403,
      );
      if (job.groups.length)
        check(
          job.targets.every((t) =>
            this.allowed(user, t.id, "dimensions.archives.import"),
          ),
          "缺少共享角色恢复权限",
          403,
        );
    }
  }
  async log(job, step) {
    await this.persist(job, {
      step,
      history: [...job.history, { at: Date.now(), step }].slice(-200),
    });
  }
  async archive(job, method) {
    if (!job.groups.length) return;
    // All shared groups are updated in one transaction. Restore has its own
    // permission check, and releasing a committed lock must always finish.
    if (["backup", "apply", "historical"].includes(method))
      await this.authorize(job);
    const dim = this.dimensions();
    check(dim, "维度中心暂不可用");
    await dim.automationArchive(method, {
      id: job.id,
      ids: job.targets.map((t) => t.id),
      groups: job.groups,
      prior: job.prior,
    });
  }
  checkRecoveryAccess(job, user) {
    for (const t of job.targets) {
      check(
        this.canTask(user, t.id, job.kind) &&
          t.actions.every(
            (a) => !a.access || this.allowed(user, t.id, a.access),
          ),
        "缺少恢复任务的操作权限",
        403,
      );
      if (job.groups.length)
        check(
          this.allowed(user, t.id, "dimensions.archives.import"),
          "缺少共享角色恢复权限",
          403,
        );
    }
  }
  async batch(job, method, label, targets = job.targets, authorize = false) {
    for (const t of targets) {
      const key = method + "/" + t.id;
      if (job.receipts[key]) continue;
      if (authorize) await this.authorize(job);
      await this.log(job, label + " · " + t.id);
      const result = await this.io.call(t.id, method, { id: job.id });
      await this.persist(job, { receipts: { ...job.receipts, [key]: result } });
    }
  }
  async missedWindow(job) {
    if (Date.now() - (job.countdownEnd || job.due) <= 60000) return false;
    const first = job.targets[0].id;
    // The first saved backup commits this workflow to reconciliation. Never
    // cancel a machine which may have already saved, stopped or changed worlds.
    if (job.receipts["backup/" + first]) return false;
    if (job.maintenanceStarted) {
      let receipt;
      try {
        receipt = await this.io.call(first, "status", { id: job.id });
      } catch (e) {
        // The game may be offline doing exactly what it was asked to do.
        if (e.transient && Date.now() - job.updated < 900000) return true;
        throw e;
      }
      if (!["reserved", "cancelled"].includes(receipt.phase)) {
        check(["arming","stopping","copying","copied","applying","starting","restoring","restored-closed",
          "restored","fault","backed","verified","open"].includes(receipt.phase), "无法确认游戏机维护状态");
        return false;
      }
    }
    const ids = new Set(job.reserved);
    if (job.reserving) {
      const owner = await this.io.call(job.reserving, "ownership");
      if (owner.active === job.id) ids.add(job.reserving);
    }
    await this.batch(job, "abort", "取消过期维护", job.targets.filter(t => ids.has(t.id)));
    await this.persist(job, { status:"expired", step:"维护窗口已过期", reserving:null });
    return true;
  }
  async execute(job) {
    if (job.status === "scheduled") {
      // Cloud.tick yields to a due task. Let an already running transfer
      // finish before reserving any member, without extending the deadline.
      const waiting = this.waitingForUpload(job);
      if (Date.now() - job.due > 60000)
        return this.persist(job, { status: "expired", step: waiting ? "异地备份未结束，维护窗口已过期" : "错过预约" });
      if (waiting) return;
      check(
        !job.targets.some((t) => t.protocol !== 2 && t.old?.world),
        "旧版预约需要重新预检",
      );
      await this.authorize(job);
      // Scheduled plans survive a process restart and directory relocation,
      // but never change the selected world, storage settings or action scope.
      const targets = [];
      for (const t of job.targets) {
        if (t.protocol !== 2) {
          targets.push(t);
          continue;
        }
        const info = await this.io.call(t.id, "info");
        if (info.facts.nonce === t.instance && job.due <= job.updated + 1000) {
          targets.push(t);
          continue;
        }
        if (job.kind === "reset") {
          await this.authorize(job);
          await this.io.transfer(job.source, t.id, job.sha);
        }
        const plan = await this.io.call(t.id, "preview", {
          kind: job.kind,
          autoRestore: job.autoRestore,
          actions: t.actions,
          sha: job.sha,
          prior: job.prior,
        });
        check(
          same(t.old, plan.old) &&
            same(t.new, plan.new) &&
            t.storage.revision === plan.storage.revision,
          "预约后世界或存档设置已变化，请重新预检",
        );
        targets.push({ ...t, ...plan });
      }
      await this.persist(job, { status: "running", targets });
    }
    if (["recovering", "reopening"].includes(job.status))
      return this.recover(job);
    if (!job.decision) {
      if (await this.missedWindow(job)) return;
      for (const t of job.targets) {
        if (job.reserved.includes(t.id)) continue;
        await this.bind(t.id, t.instance);
        await this.authorize(job);
        await this.persist(job, { reserving: t.id });
        await this.io.call(t.id, "reserve", {
          ...t,
          id: job.id,
          kind: job.kind,
          single: job.targets.length === 1 && !job.groups.length,
          autoRestore: job.autoRestore,
          prior: job.prior,
          sha: job.sha,
        });
        await this.persist(job, {
          reserved: [...job.reserved, t.id],
          reserving: null,
        });
      }
      if (!job.maintenanceStarted && await this.missedWindow(job)) return;
      if (job.notice && !job.countdownEnd) {
        await this.log(job, "维护前广播");
        for (const t of job.targets) {
          await this.authorize(job);
          await this.io.call(t.id, "notice", {
            id: job.id,
            seconds: job.notice,
          });
        }
        await this.persist(job, {
          countdownEnd: Date.now() + job.notice * 1000,
        });
      }
      if (job.countdownEnd > Date.now()) return;
      if (!job.maintenanceStarted)
        await this.persist(job, { maintenanceStarted: true });
      const autonomous =
        job.targets.length === 1 &&
        job.targets[0].protocol === 2 &&
        !job.groups.length;
      await this.batch(
        job,
        "backup",
        autonomous ? "游戏机执行并核验" : "保存退出并备份",
        job.targets,
        true,
      );
      // A single autonomous machine may already have reopened. Recheck only
      // before pending mutations so a final receipt can survive actor expiry.
      await this.archive(job, "backup");
      if (!autonomous && job.kind !== "backup") {
        await this.batch(job, "apply", "替换世界与清理数据", job.targets, true);
        if (job.targets.some((t) => t.actions.some((a) => a.kind === "shared")))
          await this.archive(job, "apply");
        if (job.kind === "rollback") await this.archive(job, "historical");
      }
      await this.batch(job, "verify", "启动并核验");
      await this.persist(job, { decision: "open", status: "opening" });
    }
    await this.archive(job, "release");
    await this.batch(job, "open", "开放游戏服");
    // Only prune after every participant has reopened. Retention errors must
    // never roll back a world that is already open for players.
    for (const t of job.targets) {
      if (!t.storage?.keep) continue;
      try {
        const { removed, warning } = await this.io.call(t.id, "prune", {
          id: job.id,
        });
        for (const key of removed) {
          const previous = this.jobs.get(key);
          if (previous && previous.targets.some((p) => p.id === t.id)) {
            await this.persist(previous, {
              removed: [...new Set([...(previous.removed || []), t.id])],
              updated: previous.updated,
            });
          }
        }
        if (removed.length)
          await this.log(
            job,
            "已清理 " + removed.length + " 份过期备份 · " + t.id,
          );
        if (warning) await this.log(job, "旧备份清理未完成 · " + warning);
      } catch (e) {
        await this.log(job, "旧备份清理未完成 · " + e.message);
      }
    }
    await this.persist(job, { status: "completed", step: "已完成", error: "", completedAt: Date.now() });
  }
  async recover(job) {
    const reserved = [...job.reserved];
    if (job.reserving && !reserved.includes(job.reserving)) {
      const owner = await this.io.call(job.reserving, "ownership");
      if (owner.active === job.id) reserved.push(job.reserving);
    }
    const targets = job.targets.filter((t) => reserved.includes(t.id));
    if (job.status === "recovering") {
      for (const target of targets) {
        if (job.receipts["restore/" + target.id]) continue;
        this.checkRecoveryAccess(
          job,
          await this.ctx.auth.authenticateActor(job.actor),
        );
        await this.batch(job, "restore", "恢复旧服", [target]);
      }
      if (job.groups.length) {
        this.checkRecoveryAccess(
          job,
          await this.ctx.auth.authenticateActor(job.actor),
        );
        await this.archive(job, "restore");
      }
      await this.persist(job, { decision: "reopen", status: "reopening" });
    }
    await this.archive(job, "release");
    await this.batch(job, "reopen", "开放旧服", targets);
    await this.persist(job, {
      status: "restored",
      step: "旧服已恢复",
      error: "",
    });
  }
  tick() {
    if (this.closed) return;
    for (const job of this.jobs.values()) {
      if (
        this.running.has(job.id) ||
        this.controlling.has(job.id) ||
        !active.includes(job.status) ||
        job.due > Date.now() ||
        (job.status === "running" && job.countdownEnd > Date.now())
      )
        continue;
      this.running.set(
        job.id,
        this.execute(job)
          .catch(async (e) => {
            if (
              e.localRestore &&
              job.targets.length === 1 &&
              !job.groups.length
            ) {
              return this.persist(job, {
                status: "restored",
                step: "已在游戏机恢复旧服",
                error: e.message,
              });
            }
            if (
              job.autoRestore &&
              e.verificationFailed &&
              !job.decision &&
              !job.rollback &&
              job.targets.every((t) => job.receipts["backup/" + t.id])
            ) {
              try {
                await this.authorize(job);
                this.checkRecoveryAccess(
                  job,
                  await this.ctx.auth.authenticateActor(job.actor),
                );
                await this.log(job, "启动核验失败 · " + e.message);
                await this.persist(job, {
                  status: "recovering",
                  rollback: true,
                  step: "准备恢复旧服",
                  error: e.message,
                });
                return;
              } catch (permissionError) {
                e = permissionError;
              }
            }
            const status =
              job.reserved.length || job.reserving || job.decision
                ? "held"
                : "failed";
            await this.persist(job, {
              status,
              error: e.message,
              step: "执行暂停",
            });
          })
          .finally(() => this.running.delete(job.id)),
      );
    }
  }
  control(user, source, input, method, controlAuditId) {
    return this.exclusive(async () => {
      const job = this.jobs.get(input.id);
      check(
        job?.targets.some((t) => t.id === source) &&
          this.mayAccessJob(user, job),
        "任务不存在或无权操作",
        403,
      );
      check(!this.running.has(job.id), "步骤执行中");
      this.controlling.add(job.id);
      try {
        if (method === "cancel") {
          check(job.status === "scheduled", "仅可取消预约");
          await this.persist(job, { status: "cancelled", step: "已取消" });
        } else {
          check(job.status === "held", "当前任务无需恢复");
          check(
            method !== "restore" || job.decision !== "open",
            "已进入开放阶段，请继续执行",
          );
          const status =
            job.decision === "open"
              ? "opening"
              : job.decision === "reopen"
                ? "reopening"
                : method === "restore" || job.rollback
                  ? "recovering"
                  : "running";
          const actor = actorOf(user);
          if (status === "running") {
            await this.authorize({ ...job, actor });
          } else if (status === "recovering") {
            this.checkRecoveryAccess(job, await this.ctx.auth.authenticateActor(actor));
          }
          await this.persist(job, {
            controlAuditId,
            operator: user.username,
            actor,
            status,
            rollback: status === "recovering",
            error: "",
          });
        }
        return this.summary(job);
      } finally {
        this.controlling.delete(job.id);
      }
    });
  }
}
