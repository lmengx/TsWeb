export function createBanFixtures({ multiIp = false } = {}) {
  const at = (text) => new Date("2026-11-" + text + "+08:00").getTime();
  const seed = [
    [
      101,
      "ip:203.0.113.42",
      "使用异常客户端，多次触发物品检测",
      "管理员 · Orion",
      at("21T09:18:00"),
      null,
    ],
    [
      100,
      "acc:暮色旅人",
      "破坏公共建筑，管理员复核后处理",
      "管理员 · Luna",
      at("20T22:36:00"),
      null,
    ],
    [
      99,
      "uuid:7f8b3f22-6a04-4c1c-a9e3-2a09b873cad1",
      "异常连接行为，暂停访问 24 小时",
      "自动防护",
      at("20T20:15:00"),
      at("21T20:15:00"),
    ],
    [
      98,
      "acc:Stonewalker",
      "恶意刷屏，临时限制进入",
      "管理员 · Orion",
      at("20T18:42:00"),
      at("22T18:42:00"),
    ],
    [
      97,
      "ip:198.51.100.18",
      "多次违反服务器规则",
      "管理员 · Luna",
      at("20T16:08:00"),
      null,
    ],
    [
      96,
      "acc:Cloud_Arc",
      "未经允许使用自动化脚本",
      "管理员 · Orion",
      at("19T23:19:00"),
      null,
    ],
    [
      95,
      "acc:微光拾荒者",
      "异常物品来源，等待人工复核",
      "自动防护",
      at("19T21:14:00"),
      at("23T21:14:00"),
    ],
    [
      94,
      "ip:203.0.113.117",
      "重复连接导致服务器负载异常",
      "自动防护",
      at("19T17:26:00"),
      at("24T17:26:00"),
    ],
    [
      93,
      "acc:Luna_07",
      "公共频道争执，临时冷却",
      "管理员 · Luna",
      at("18T11:10:00"),
      at("19T11:10:00"),
    ],
    [
      92,
      "acc:NorthWind",
      "违规建筑，已完成申诉复核",
      "管理员 · Orion",
      at("17T10:22:00"),
      at("18T10:22:00"),
    ],
    [91, "acc:Amber", "异常物品检测", "自动防护", at("16T08:15:00"), null],
    [
      90,
      "acc:River_02",
      "短时连接限制",
      "自动防护",
      at("15T17:30:00"),
      at("16T17:30:00"),
    ],
    [
      89,
      "ip:198.51.100.25",
      "滥用聊天频道",
      "管理员 · Luna",
      at("15T10:00:00"),
      at("16T10:00:00"),
    ],
    [88, "acc:远山", "重复违规", "管理员 · Orion", at("14T20:00:00"), null],
  ];
  if (multiIp) {
    seed.find(([ticket]) => ticket === 100)[5] = Date.now() + 2 * 86400000;
    const [, , ...details] = seed.find(([ticket]) => ticket === 100);
    seed.splice(2, 0,
      [102, "uuid:4c81ba5f-833e-4b4f-a962-00348b3a3e1d", ...details],
      ...Array.from({ length: 12 }, (_, index) =>
        [103 + index, "ip:192.0.2." + (20 + index), ...details]),
    );
  }
  const bans = seed.map(
    ([ticket, identifier, reason, operator, startMs, endMs]) => ({
      ticket,
      identifier,
      reason,
      operator,
      startMs,
      endMs,
      permanent: endMs == null,
      expired: endMs != null && endMs <= Date.now(),
    }),
  );
  const fixtureEntries = (ban) => {
    const isIp = ban.identifier.startsWith("ip:"),
      isAccount = ban.identifier.startsWith("acc:");
    const player = isAccount
      ? ban.identifier.slice(4)
      : {
          101: "暮色旅人",
          99: "像素旅人",
          97: "远岸",
          94: "Arch_32",
          89: "小岛",
        }[ban.ticket] || "访客";
    return Array.from({ length: ban.ticket === 101 ? 14 : 4 }, (_, i) => {
      const recent = i < 3;
      return {
        id: "preview-" + ban.ticket + "-" + i,
        time: recent
          ? Math.max(
              ban.startMs + (3 - i) * 3600000,
              at("21T14:48:00") -
                (101 - ban.ticket) * 11 * 60000 -
                i * 5 * 3600000,
            )
          : ban.startMs - (i + 1) * 7200000,
        outcome: recent
          ? i === 0
            ? "entered"
            : isAccount
              ? "authenticated"
              : "connected"
          : i % 2
            ? "authenticated"
            : "entered",
        player,
        account: isAccount ? player : recent ? "" : player,
        ip: isIp
          ? ban.identifier.slice(3)
          : ban.ticket === 100
            ? "203.0.113.42"
            : "198.51.100." + ((ban.ticket % 180) + 10),
        uuid: "7f8b3f22-6a04-4c1c-a9e3-2a09b873cad1",
      };
    });
  };

  const release = (row, time) => ({ ...row, expired: true, permanent: false,
    originalEndMs: row.endMs, releasedBy: "演示管理员", releasedAt: time, endMs: time });
  const demoTime = Date.now();
  return {
    player: {
      exists: true,
      account: {
        id: 100, username: "暮色旅人", group: "default",
        registered: "2026-10-01", lastAccess: "2026-11-20",
        uuid: bans.find(ban => ban.ticket === 102)?.identifier.slice(5),
        knownIPs: bans.filter(ban => ban.ticket >= 103).map(ban => ban.identifier.slice(3)),
      },
      stats: { health: 100, maxHealth: 100, mana: 20, maxMana: 20 }, inventory: [],
    },
    list: (serverId, released = []) => (serverId === "preview-b" ? [] : bans.map(ban =>
      released.includes(String(ban.ticket)) ? release(ban, demoTime)
        : { ...ban, expired: !ban.permanent && ban.endMs <= Date.now() })),
    entries(serverId, page = 1, released = []) {
      const entries =
        serverId === "preview-b"
          ? []
          : this.list(serverId, released)
              .filter(ban => ban.ticket <= 101)
              .flatMap((ban) =>
                fixtureEntries(ban)
                  .filter(
                    (row) => row.time >= ban.startMs && (ban.endMs == null || row.time < ban.endMs) && row.outcome !== "left",
                  )
                  .map((row) => ({
                    ...row,
                    matchedBans: [
                      {
                        ticket: ban.ticket,
                        identifier: ban.identifier,
                        startMs: ban.startMs,
                      },
                    ],
                  })),
              )
              .sort((a, b) => b.time - a.time);
      return {
        entries: entries.slice((page - 1) * 10, page * 10),
        total: entries.length,
        scope: "all",
        afterBan: true,
        retentionLimit: 10000,
        recordingSince: at("01T00:00:00"),
      };
    },
    changeDuration({ tickets, permanent, durationSeconds, mode, untilMs }) {
      const now = Date.now();
      const selected = tickets.map(t => bans.find(row => row.ticket === t));
      const endMs = permanent ? null : mode === "extend" ? selected[0].endMs + durationSeconds * 1000 : untilMs;
      if (mode === "reban" && selected.some(row => bans.some(active =>
        row.identifier === active.identifier && (active.permanent || active.endMs > now))))
        return { error: "所选标识已有生效中的封禁" };
      let next = Math.max(...bans.map(b => b.ticket));
      const auditTickets = selected.map(row => {
        if (mode !== "reban") {
          Object.assign(row, { permanent, endMs });
          return { ticket: row.ticket };
        }
        const ticket = ++next;
        bans.unshift({ ticket, identifier: row.identifier, operator: "演示管理员", reason: row.reason,
          startMs: now, endMs, permanent, expired: false });
        return { ticket, previousTicket: row.ticket, created: true };
      });
      return { mode, permanent, endMs, auditTickets };
    },
    unban(ticket) {
      const index = bans.findIndex(row => String(row.ticket) === String(ticket));
      if (index >= 0 && !bans[index].expired) bans[index] = release(bans[index], Date.now());
      return { ok: true };
    },
  };
}
