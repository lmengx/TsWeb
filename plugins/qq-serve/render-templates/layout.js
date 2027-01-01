const palettes = {
  space: {
    paper: "#0b1426",
    ink: "#e9f0ff",
    muted: "#a0b0cf",
    accent: "#9cc4ff",
    rule: "#293b58",
    panel: "#14233b",
    tile: "#1c3150",
    good: "#9cddbf",
    radius: 18,
  },
  pixel: {
    paper: "#222c32",
    ink: "#f6efd9",
    muted: "#bbc7b8",
    accent: "#f1d496",
    rule: "#4b5d50",
    panel: "#303e3e",
    tile: "#3c4b43",
    good: "#c0dca2",
    radius: 0,
  },
  cream: {
    paper: "#fcf3e8",
    ink: "#4a3930",
    muted: "#80695b",
    accent: "#96563b",
    rule: "#e3d2bd",
    panel: "#fffaf3",
    tile: "#efdfcc",
    good: "#476747",
    radius: 24,
  },
};
const xml = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[char],
  );
const clean = (value) =>
  String(value ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
const widthOf = (value, size) =>
  Array.from(String(value)).reduce(
    (sum, char) =>
      sum +
      (/[^\x00-\xff]/.test(char) ? 1 : /[ilI1.,: ]/.test(char) ? 0.32 : 0.62) *
        size,
    0,
  );
function wrap(value, width, size) {
  const lines = [];
  let current = "";
  for (const char of clean(value)) {
    if (current && widthOf(current + char, size) > width) {
      lines.push(current);
      current = "";
    }
    current += char;
  }
  lines.push(current);
  return lines;
}
const rect = (x, y, w, h, fill, radius = 0, stroke) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}" fill="${fill}"${stroke ? ` stroke="${stroke}"` : ""}/>`;
const text = (x, y, value, size, color, weight = 400, anchor = "start") =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}" text-anchor="${anchor}">${xml(value)}</text>`;
const rule = (y, color) => `<path d="M48 ${y}H912" stroke="${color}"/>`;
const multiline = (
  lines,
  x,
  y,
  size,
  color,
  weight = 400,
  leading = size + 10,
) =>
  lines
    .map((value, i) => text(x, y + i * leading, value, size, color, weight))
    .join("");
const svg = (body, height, label) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="${height}" viewBox="0 0 960 ${height}" role="img"><title>${xml(label)}</title><g font-family="Microsoft YaHei,Noto Sans CJK SC,WenQuanYi Zen Hei,sans-serif">${body}</g></svg>`;
function stamp(value, includeYear = false) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai",
        ...(includeYear ? { year: "numeric" } : {}),
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(date)
    : "时间未知";
}
function footer(data, height, p, page = 1, pages = 1, label = "TSWEB") {
  return (
    rule(height - 62, p.rule) +
    text(
      48,
      height - 27,
      label + (data.sample ? " · 演示数据 DEMO" : ""),
      18,
      p.muted,
    ) +
    text(
      912,
      height - 27,
      stamp(data.generatedAt) + ` · ${page}/${pages}`,
      18,
      p.muted,
      400,
      "end",
    )
  );
}
function landscape(theme) {
  const pixel = theme === "pixel",
    cream = theme === "cream";
  const moon = cream ? "#e8b568" : "#f3ddaa",
    back = cream ? "#e5d1bb" : pixel ? "#40525a" : "#203d61",
    front = cream ? "#bac5a0" : pixel ? "#63785c" : "#335878";
  let body = `<circle cx="792" cy="111" r="39" fill="${moon}" opacity="0.9"/>`;
  if (!cream)
    for (const [x, y] of [
      [580, 58],
      [685, 96],
      [908, 62],
      [880, 153],
      [650, 46],
      [726, 36],
    ])
      body += rect(x, y, pixel ? 5 : 3, pixel ? 5 : 3, "#dbe7cf");
  body += `<path fill="${back}" d="${pixel ? "M478 292V239H529V205H572V170H618V205H652V237H687V196H731V160H775V205H820V233H865V189H914V230H960V320H478Z" : "M450 320L590 170L683 258L755 153L960 314V320Z"}"/>`;
  body += `<path fill="${front}" d="${pixel ? "M406 306V286H472V267H536V291H610V258H679V281H750V249H819V270H893V284H960V320H406Z" : "M408 320Q545 229 660 286Q825 214 960 283V320Z"}"/>`;
  body += rect(0, 316, 960, 7, cream ? "#a5af82" : "#879f6b");
  body += `<path fill="${cream ? "#71896d" : "#9caf85"}" d="M875 297L898 252L921 297H906V317H891V297Z"/>`;
  return body;
}
function home(data, theme, options) {
  const p = palettes[theme],
    responding = data.rows.filter((row) => row.available).length;
  const total = data.rows
    .filter((row) => row.available)
    .reduce((sum, row) => sum + row.players.length, 0);
  const connected = options.botStatus?.connected;
  let body = rect(0, 0, 960, 540, p.paper) + landscape(theme);
  body += text(48, 47, "TSWEB / ADVENTURE HUB", 18, p.muted);
  body +=
    rect(741, 27, 171, 40, p.panel, p.radius) +
    text(
      827,
      54,
      connected === true
        ? "● 机器人在线"
        : connected === false
          ? "机器人未连接"
          : "机器人状态未知",
      19,
      connected === true ? p.good : p.muted,
      500,
      "middle",
    );
  body += text(48, 132, "下一场冒险，从这里开始。", 43, p.ink, 700);
  body += text(48, 187, "查服务器 · 看在线 · 管理你的游戏账号", 25, p.accent);
  const metrics = [
    ["可用服务器", `${responding} / ${data.rows.length}`],
    [
      responding !== data.rows.length ? "已确认在线" : "全服在线",
      `${total} 人`,
    ],
    ["账号服务", "注册 · 绑定"],
  ];
  metrics.forEach(([label, value], i) => {
    const x = 48 + i * 296;
    body +=
      rect(x, 349, 272, 103, p.panel, p.radius) +
      text(x + 22, 382, label, 20, p.muted) +
      text(x + 22, 425, value, 32, p.ink, 700);
  });
  if (responding !== data.rows.length)
    body += text(
      48,
      340,
      "部分服务器未响应，在线人数仅统计已响应服务器。",
      17,
      p.muted,
    );
  return svg(
    body + footer(data, 540, p, 1, 1, "TSWEB / 主菜单"),
    540,
    "TSWeb 机器人主页",
  );
}
const amount = (value) =>
  Number.isFinite(value) && value >= 0 ? String(Math.floor(value)) : "未获取";
const duration = (value) =>
  !Number.isFinite(value) || value < 0
    ? "未获取"
    : value < 60
      ? `${Math.floor(value)} 分钟`
      : `${Math.floor(value / 60)} 小时 ${Math.floor(value % 60)} 分钟`;
function card(p, body, height, label, sample = false) {
  if (sample) {
    body += text(912, height + 3, "演示数据 DEMO", 18, p.muted, 400, "end");
    height += 31;
  }
  return svg(rect(0, 0, 960, height, p.paper) + body, height, label);
}
function heading(p, title, meta = "") {
  return (
    text(48, 84, title, 43, p.ink, 700) +
    text(912, 80, meta, 24, p.accent, 500, "end")
  );
}
function account(data, theme, profile) {
  if (typeof profile?.bound !== "boolean")
    throw Object.assign(new Error("账户图片需要真实绑定状态"), { status: 400 });
  const p = palettes[theme],
    { central, username } = profile,
    onebot = profile.adapter === "onebot";
  const finish = (body, h, label) => card(p, body, h, label, data.sample);
  if (!profile.bound) {
    if (profile.migrationRequired || profile.pending) {
      const migration = profile.migrationRequired;
      const title = migration ? "历史账号待迁入" : "等待游戏内验证";
      const inline = widthOf(username, 24) <= 480;
      let b = heading(p, title, inline ? username : ""),
        extra = 0;
      if (!inline) {
        const lines = wrap(username, 860, 28);
        b += multiline(lines, 48, 137, 28, p.accent, 600, 39);
        extra = lines.length * 39 + 20;
      }
      if (migration) {
        b +=
          rect(48, 125 + extra, 864, 140, p.panel, p.radius) +
          text(
            76,
            181 + extra,
            "请联系管理员迁入原账号并核对 QQ 关联。",
            29,
            p.ink,
            600,
          ) +
          text(
            76,
            229 + extra,
            "无需重新注册，迁入后可私聊设置密码。",
            25,
            p.muted,
          );
      } else {
        b +=
          text(48, 164 + extra, "请进入游戏完成验证。", 31, p.ink, 600) +
          text(
            48,
            233 + extra,
            "如需重新办理，请先发送「取消绑定」。",
            25,
            p.muted,
          );
      }
      return finish(b, (migration ? 307 : 287) + extra, title);
    }
    const title = "尚未绑定角色";
    const rows = [
      ["注册账号", "注册 角色名"],
      ["绑定账号", "绑定 角色名"],
    ];
    if (onebot || central) rows.push(["设置密码", "改密码 新密码", "私聊"]);
    else rows.push(["旧版 QQ 账号", "绑定转移"]);
    let b = heading(p, title),
      y = 124;
    for (const [label, value, flag] of rows) {
      b +=
        rect(48, y, 864, 92, p.panel, p.radius) +
        text(78, y + 57, label, 27, p.muted, 500) +
        text(330, y + 58, value, 30, p.ink, 600);
      if (flag)
        b +=
          rect(785, y + 21, 100, 50, p.tile, p.radius) +
          text(835, y + 54, flag, 22, p.accent, 600, "middle");
      y += 106;
    }
    if (!onebot && !central) {
      b += text(
        48,
        y + 25,
        "已有角色需在游戏内验证，初始密码仅通过机器人私聊交付。",
        24,
        p.muted,
      );
      y += 46;
    }
    return finish(b, y + 28, title);
  }
  const game = profile.game,
    character = game?.found === true ? game : null;
  const fields = [
    ["服务器", game?.server || "暂不可用"],
    ["游戏用户组", profile.group || character?.group || "未获取"],
    ["累计游戏时长", duration(game?.onlineMinutes)],
    ["死亡次数", amount(character?.deaths)],
    ["钓鱼任务", amount(character?.fishingQuests)],
  ];
  if (onebot && profile.qq) fields.push(["QQ", clean(profile.qq)]);
  const names = wrap(username || "角色名未返回", 698, 43);
  let b =
    multiline(names, 48, 84, 43, p.ink, 700, 55) +
    text(912, 80, "已绑定", 24, p.accent, 500, "end");
  let y = 122 + (names.length - 1) * 55;
  for (let i = 0; i < fields.length; i += 2) {
    const pair = fields
      .slice(i, i + 2)
      .map(([label, value]) => ({ label, lines: wrap(value, 370, 29) }));
    const h = 102 + (Math.max(...pair.map((f) => f.lines.length)) - 1) * 38;
    pair.forEach(({ label, lines }, col) => {
      const x = 48 + 444 * col;
      b +=
        rect(x, y, pair.length === 1 ? 864 : 420, h, p.panel, p.radius) +
        text(x + 22, y + 35, label, 21, p.muted) +
        multiline(lines, x + 22, y + 78, 29, p.ink, 600, 38);
    });
    y += h + 16;
  }
  const details = [];
  if (profile.boundAt)
    details.push("绑定时间  " + stamp(profile.boundAt, true));
  if (central && profile.accounts?.length > 1)
    details.push(
      "全部绑定角色：" + profile.accounts.map((a) => a.username).join("、"),
    );
  if (central && profile.qqLogin !== false && profile.pendingLogins > 0)
    details.push(
      `待确认登录：${profile.pendingLogins} 次，发送「允许登录」查看。`,
    );
  for (const detail of details) {
    const lines = wrap(detail, 854, 22);
    b += multiline(lines, 48, y + 34, 22, p.muted, 400, 32);
    y += lines.length * 32 + 10;
  }
  return finish(b, y + 26, "我的信息");
}

function playerLines(players) {
  const lines = [];
  let line = "";
  for (const name of players) {
    const joined = line ? line + "　" + name : name;
    if (widthOf(joined, 25) <= 744) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    const parts = wrap(name, 700, 25);
    line = parts.pop();
    lines.push(...parts);
  }
  if (line) lines.push(line);
  return lines;
}
function serverPages(data, kind, p) {
  const players = kind === "players",
    title = players ? "全服在线玩家" : "服务器列表";
  const online = data.rows.filter((row) => row.available);
  const total = online.reduce((n, row) => n + row.players.length, 0);
  const summary = players
    ? online.length === 0
      ? "在线人数未知"
      : `${total} 人在线` +
        (online.length < data.rows.length ? "  ·  仅统计已响应服务器" : "")
    : `${online.length} / ${data.rows.length} 可用`;
  const time = stamp(data.generatedAt);
  if (!data.rows.length)
    return [
      card(
        p,
        heading(p, title, time) +
          rect(48, 120, 864, 90, p.panel, p.radius) +
          text(80, 176, "暂无可用服务器", 28, p.muted),
        250,
        title,
        data.sample,
      ),
    ];
  const pages = [[]];
  let y = 170;
  data.rows.forEach((row, i) => {
    const names = wrap(row.name, 492, 29);
    const lines = !players
      ? wrap(row.address || "未配置游戏地址", 744, 25)
      : !row.available
        ? []
        : row.players.length
          ? playerLines(row.players)
          : ["暂无在线玩家"];
    const state = row.available ? `● 在线  ${row.players.length} 人` : "未响应";
    let offset = 0;
    do {
      const base = 76 + 38 * (names.length - 1);
      const count = Math.min(
        lines.length - offset,
        Math.floor((1200 - 170 - base - 4) / 34),
      );
      if (count < 0 || (count === 0 && lines.length))
        throw new Error("服务器名称过长");
      const h = base + (count ? 4 + 34 * count : 0);
      if (y + h > 1200) {
        pages.push([]);
        y = 170;
      }
      const labels = names.map((n, j) =>
        offset && j === names.length - 1 ? n + " · 续" : n,
      );
      let b =
        rect(48, y, 864, h, p.panel, p.radius) +
        text(73, y + 49, String(i + 1).padStart(2, "0"), 23, p.muted) +
        multiline(labels, 128, y + 49, 29, p.ink, 600, 38) +
        text(
          884,
          y + 49,
          state,
          23,
          row.available ? p.good : p.muted,
          500,
          "end",
        );
      b += multiline(
        lines.slice(offset, offset + count),
        128,
        y + base + 16,
        25,
        players ? p.ink : p.accent,
        400,
        34,
      );
      y += h + 14;
      pages.at(-1).push({ body: b, bottom: y });
      offset += count;
    } while (offset < lines.length);
  });
  return pages.map((blocks, i) => {
    const meta = time + (pages.length > 1 ? ` · ${i + 1}/${pages.length}` : "");
    const b =
      heading(p, title, meta) +
      text(48, 138, summary, 25, p.accent, 600) +
      blocks.map((row) => row.body).join("");
    return card(p, b, blocks.at(-1).bottom + 26, title, data.sample);
  });
}

function resultCard(p, { title, name = "", tip = "", notice = false }) {
  const inline = widthOf(name, 29) + widthOf(title, 39) <= 720;
  const path = notice ? "M78 65v18 M78 94v1" : "M65 80l9 9 17-19";
  let b =
    `<circle cx="78" cy="80" r="30" fill="${p.tile}"/><path d="${path}" stroke="${notice ? p.accent : p.good}" fill="none" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>` +
    text(130, 94, title, 39, p.ink, 700);
  let y = 136;
  if (inline) b += text(912, 91, name, 29, p.accent, 600, "end");
  else {
    const names = wrap(name, 852, 29);
    b += multiline(names, 48, y + 18, 29, p.accent, 600, 40);
    y += names.length * 40 + 8;
  }
  if (tip) {
    const lines = wrap(tip, 806, 27),
      h = 42 + 36 * lines.length;
    b +=
      rect(48, y, 864, h, p.panel, p.radius) +
      multiline(lines, 74, y + 50, 27, p.ink, 400, 36);
    y += h + 16;
  }
  return card(p, b, y + 22, title);
}
function lotteryCard(p, { winner, count, unavailable = [] }) {
  const title = "在线抽奖",
    inline = widthOf(winner.serverName, 24) <= 550;
  let b = heading(p, title, inline ? winner.serverName : ""),
    y = 123;
  const fields = [["中奖玩家", winner.nickname, 42]];
  if (winner.username !== winner.nickname)
    fields.push(["角色账号", winner.username, 29]);
  if (!inline) fields.push(["服务器", winner.serverName, 29]);
  for (const [label, value, size] of fields) {
    const lines = wrap(value, 594, size),
      lineHeight = size + 10,
      h = 60 + lines.length * lineHeight;
    b +=
      rect(48, y, 864, h, p.panel, p.radius) +
      text(78, y + 70, label, 27, p.muted) +
      multiline(lines, 283, y + 72, size, p.accent, 700, lineHeight);
    y += h + 12;
  }
  b +=
    text(48, y + 45, `奖池 ${count} 个在线连接`, 24, p.muted) +
    text(912, y + 45, "管理员发奖", 24, p.muted, 400, "end");
  y += 65;
  if (unavailable.length) {
    const lines = wrap("未响应、未纳入：" + unavailable.join("、"), 850, 24);
    b += multiline(lines, 48, y + 24, 24, p.muted, 400, 34);
    y += lines.length * 34;
  }
  return card(p, b, y + 20, title);
}
export function renderFeedbackPages(value, theme = "pixel", feedback) {
  const p = palettes[theme] || palettes.pixel;
  if (feedback?.lottery) return [lotteryCard(p, feedback.lottery)];
  if (feedback?.title) return [resultCard(p, feedback)];
  const lines = String(value || "暂无结果")
    .split(/\r?\n/)
    .flatMap((line) => wrap(line, 844, 30));
  const pages = [];
  for (let start = 0; start < lines.length; start += 38) {
    const chunk = lines.slice(start, start + 38);
    let h = 76 + chunk.length * 42;
    let b = multiline(chunk, 48, 82, 30, p.ink, 500, 42);
    if (lines.length > 38) {
      b += text(
        912,
        h + 8,
        `${pages.length + 1} / ${Math.ceil(lines.length / 38)}`,
        19,
        p.muted,
        400,
        "end",
      );
      h += 36;
    }
    pages.push(card(p, b, h, "操作结果"));
  }
  return pages;
}

export function renderSvgPages(
  data,
  kind = "servers",
  theme = "pixel",
  options = {},
) {
  if (
    !Object.hasOwn(palettes, theme) ||
    !["home", "account", "servers", "players"].includes(kind)
  )
    throw Object.assign(new Error("渲染风格或图片类型无效"), { status: 400 });
  if (kind === "home") return [home(data, theme, options)];
  if (kind === "account") return [account(data, theme, options.profile)];
  return serverPages(data, kind, palettes[theme]);
}
