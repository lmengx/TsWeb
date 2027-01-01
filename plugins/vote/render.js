// Four production voting layouts. Preview and bot messages share this SVG renderer.
const esc = (value) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&apos;",
        })[c],
    );
const num = (v) =>
  typeof v === "number" && Number.isFinite(v)
    ? String(Math.round(v * 100) / 100)
    : "—";
const date = (v) =>
  v && Number.isFinite(new Date(v).getTime())
    ? new Date(v).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "长期有效";
export const voteDesigns = {
  paper: {
    name: "白纸公报",
    subtitle: "留白 / 编辑排版 / 朱红反馈",
    bg: "#e9e9e4",
    paper: "#ffffff",
    ink: "#25282b",
    muted: "#717779",
    line: "#e3e4df",
    theme: "#414a50",
    soft: "#f5f5f1",
    op: "#bf4e39",
    opBg: "#fff0e9",
    leader: "#896014",
    leaderBg: "#fff6df",
    leaderLine: "#d5b66c",
    radius: 0,
  },
  orbit: {
    name: "午夜信号",
    subtitle: "深蓝 / 数据仪表 / 青柠反馈",
    bg: "#0b1120",
    paper: "#111c2e",
    ink: "#eff2fc",
    muted: "#a3b0c7",
    line: "#2b3a51",
    theme: "#9baaff",
    soft: "#1a283d",
    op: "#d7ef85",
    opBg: "#28362b",
    leader: "#f2d58b",
    leaderBg: "#302b20",
    leaderLine: "#b99b58",
    calendarBody: "#111c2e",
    radius: 22,
  },
  grove: {
    name: "苔原手札",
    subtitle: "鼠尾草 / 双列卡片 / 莓紫反馈",
    bg: "#e8ede5",
    paper: "#f7f8f2",
    ink: "#2c3d33",
    muted: "#68796b",
    line: "#d7dfd2",
    theme: "#5a765f",
    soft: "#ecf0e7",
    op: "#945577",
    opBg: "#f5eaf0",
    leader: "#896014",
    leaderBg: "#fff6df",
    leaderLine: "#d5b66c",
    radius: 24,
  },
  ticket: {
    name: "海盐票根",
    subtitle: "暖纸 / 双栏回执 / 墨青反馈",
    bg: "#dedbd1",
    paper: "#fcf7ec",
    ink: "#2d3a41",
    muted: "#6d7067",
    line: "#d8cfbe",
    theme: "#a56749",
    soft: "#f3ecdd",
    op: "#256f77",
    opBg: "#e4efea",
    leader: "#896014",
    leaderBg: "#f8edcf",
    leaderLine: "#c5a55e",
    radius: 0,
  },
};
const rect = (x, y, w, h, fill, r = 0, stroke = "") =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"${stroke ? ` stroke="${stroke}" stroke-width="1.5"` : ""}/>`;
const txt = (
  x,
  y,
  t,
  s = 24,
  c = "#25282b",
  weight = 400,
  anchor = "start",
  family = "",
) =>
  `<text x="${x}" y="${y}" font-size="${s}" fill="${c}" font-weight="${weight}" text-anchor="${anchor}"${family ? ` font-family="${family}"` : ""}>${esc(t)}</text>`;
const line = (x, y, w, color, dashed = false) =>
  `<path d="M${x} ${y}h${w}" stroke="${color}"${dashed ? ' stroke-dasharray="5 7"' : ""}/>`;
const circle = (x, y, r, color) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}"/>`;
function wrap(value, size, width) {
  const result = [];
  let current = "",
    used = 0;
  for (const ch of String(value ?? "")) {
    const w = /[^\x00-\xff]/.test(ch) ? size : size * 0.56;
    if (ch === "\n" || used + w > width) {
      result.push(current);
      current = "";
      used = 0;
      if (ch === "\n") continue;
    }
    current += ch;
    used += w;
  }
  if (current) result.push(current);
  return result;
}
function block(value, x, y, width, size, color, weight = 400, leading = 1.45) {
  const lines = wrap(value, size, width);
  return {
    svg: lines
      .map((v, i) =>
        txt(x, y + size + i * size * leading, v, size, color, weight),
      )
      .join(""),
    height: lines.length * size * leading,
  };
}
function pill(label, x, y, fg, bg, size = 18) {
  const width = Math.max(
    58,
    [...String(label)].reduce(
      (s, c) => s + (/[^\x00-\xff]/.test(c) ? size : size * 0.57),
      0,
    ) + 25,
  );
  return {
    svg:
      rect(x, y, width, 32, bg, 16) +
      txt(x + width / 2, y + 23, label, size, fg, 600, "middle"),
    width,
  };
}
function author(option) {
  if (option.type !== "custom") return "";
  if (option.anonymous) return "匿名提案";
  const name = [
    option.proposerDisplay,
    option.proposerPlayer,
    option.proposerNickname,
    option.proposer,
  ]
    .map((value) => String(value ?? "").trim())
    .find(Boolean);
  const n = name?.startsWith("qq:")
    ? "QQ " + name.slice(3)
    : name || (option.proposerQq ? "QQ " + option.proposerQq : "未记录");
  return "提案人：" + n;
}
export function countdownState(round, now = Date.now()) {
  const closed =
    round.archived || !!round.closedAt || round.status === "closed";
  if (!round.endAt)
    return {
      label: closed ? "已结束" : "长期有效",
      values: closed ? ["00", "00", "00"] : ["—", "—", "—"],
      caption: "未设置截止时间",
      status: round.archived ? "已归档" : closed ? "已结束" : "进行中",
    };
  const end = new Date(round.endAt).getTime();
  if (!Number.isFinite(end))
    return {
      label: "时间待确认",
      values: ["—", "—", "—"],
      caption: "截止时间无效",
      status: closed ? "已结束" : "进行中",
    };
  const ended = closed || end <= Number(now),
    minutes = ended ? 0 : Math.ceil((end - Number(now)) / 60000);
  return {
    label: ended ? "已结束" : "剩余时间",
    values: [
      Math.floor(minutes / 1440),
      Math.floor((minutes % 1440) / 60),
      minutes % 60,
    ].map((v) => String(v).padStart(2, "0")),
    caption: "截止 " + date(round.endAt).replaceAll("/", "-") + "（北京时间）",
    status: round.archived ? "已归档" : ended ? "已结束" : "进行中",
  };
}
function receiptTitle(m) {
  if (m.action === "cast" && m.current?.id) return "投票成功";
  if (m.action === "propose" && m.current?.id)
    return m.result.existing ? "提案查询" : "提案成功";
  return "社区投票";
}
function calendar(m, p, x, y, width, { inverse = false } = {}) {
  const state = countdownState(m.round, m.now);
  if (state.status !== "进行中" || state.label !== "剩余时间") {
    const label = m.round.endAt
      ? state.caption
      : state.status === "进行中"
        ? "长期有效"
        : "";
    const caption = block(
      label,
      x,
      y + 5,
      width,
      width > 380 ? 22 : 17,
      inverse ? "#f6f8ef" : p.theme,
      600,
    );
    return {
      ...caption,
      height: label ? caption.height + 12 : 0,
      status: state.status,
    };
  }
  const wide = width >= 600,
    gap = 9,
    cellWidth = wide ? 92 : (width - gap * 2) / 3,
    cellY = y + 29;
  const labelColor = inverse ? "#e4ecdf" : p.muted,
    headerBg = inverse ? "#dce7d9" : p.theme,
    headerInk = inverse ? p.theme : p.paper,
    numberBg = inverse ? "#f7f8f2" : p.calendarBody || p.soft;
  let svg =
    `<g data-countdown="true" data-countdown-label="${state.label}">` +
    txt(x, y + 16, state.label, 17, labelColor, 500);
  for (let i = 0; i < 3; i++) {
    const left = x + i * (cellWidth + gap),
      value = state.values[i],
      size = Math.min(
        36,
        Math.max(17, Math.floor((cellWidth - 16) / value.length / 0.64)),
      );
    svg +=
      `<g data-time-unit="${["days", "hours", "minutes"][i]}" data-time-value="${value}">` +
      rect(left, cellY, cellWidth, 80, numberBg, 8) +
      rect(left, cellY, cellWidth, 23, headerBg, 8) +
      txt(
        left + cellWidth / 2,
        cellY + 17,
        ["天", "小时", "分钟"][i],
        14,
        headerInk,
        500,
        "middle",
      ) +
      txt(left + cellWidth / 2, cellY + 64, value, size, p.ink, 600, "middle") +
      "</g>";
  }
  const caption = block(
    state.caption,
    wide ? x + 3 * (cellWidth + gap) + 24 : x,
    wide ? y + 52 : cellY + 91,
    wide ? width - 3 * (cellWidth + gap) - 24 : width,
    wide ? 18 : 16,
    labelColor,
  );
  svg += caption.svg + "</g>";
  return {
    svg,
    height: wide ? 114 : 120 + caption.height,
    status: state.status,
  };
}
function model(result, action, now) {
  const round = result.round || {},
    options = round.options || [],
    mine = round.my || {};
  const current =
    action === "cast"
      ? result.castOption
      : action === "propose"
        ? result.option
        : null;
  const optionIds = new Set(options.map((o) => o.id).filter(Boolean));
  const selected = new Set(
    (mine.votedOptions || []).filter((id) => optionIds.has(id)),
  );
  const topScore = options.reduce(
    (max, option) =>
      Number.isFinite(Number(option.score))
        ? Math.max(max, Number(option.score))
        : max,
    0,
  );
  const ended = countdownState(round, now).status !== "进行中";
  const leaders = new Set(
    ended && topScore > 0
      ? options.filter((option) => Number(option.score) === topScore)
      : [],
  );
  return {
    result,
    action,
    round,
    options,
    mine,
    current,
    selected,
    leaders,
    now,
    personal: !!round.my,
    totalScore: options.reduce((s, o) => s + (Number(o.score) || 0), 0),
    totalVotes: options.reduce((s, o) => s + (Number(o.votes) || 0), 0),
    viewer: result.viewer?.name,
  };
}
function status(o, m) {
  return o.id && m.current?.id === o.id
    ? m.action === "cast"
      ? typeof m.result.weight === "number" && Number.isFinite(m.result.weight)
        ? "+" + num(m.result.weight) + " 分"
        : ""
      : m.result.existing
        ? "提案已存在"
        : "提案已加入"
    : "";
}
function voteCheck(x, y, p, r = 11) {
  return `<g data-vote-check="true">${circle(x, y, r, p.op)}<path d="M${x - r * 0.47} ${y}l${r * 0.32} ${r * 0.34} ${r * 0.64}-${r * 0.72}" fill="none" stroke="${p.paper}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></g>`;
}
function leaderBadge(o, m, p, x, y) {
  if (!m.leaders.has(o)) return "";
  const label = m.leaders.size > 1 ? "并列最高" : "最高分";
  const width = label.length * 16 + 44;
  return `<g data-leader-badge="true">${rect(x, y, width, 30, p.leaderBg, 8)}<path d="M${x + 10} ${y + 10}l5 4 5-7 5 7 5-4-2 12H${x + 12}Z" fill="none" stroke="${p.leader}" stroke-width="1.7" stroke-linejoin="round"/>${txt(x + 37, y + 21, label, 16, p.leader, 700)}</g>`;
}
const leaderBadgeWidth = (m) => (m.leaders.size > 1 ? 4 : 3) * 16 + 44;
function shell(p, height, content, key) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="${height}" viewBox="0 0 960 ${height}" data-design="${key}" data-layout="${key}"><title>${p.name} · 投票反馈</title>${rect(0, 0, 960, height, p.bg)}<g font-family="Microsoft YaHei,Noto Sans CJK SC,WenQuanYi Zen Hei,sans-serif">${content}</g></svg>`;
}

// Keep persisted theme keys compatible while replacing their visual designs.
const themeDesigns = Object.freeze({
  mist: "paper",
  space: "orbit",
  pixel: "grove",
  cream: "ticket",
});
const PAGE_HEIGHT = 3600;
const PAGE_LABEL_RESERVE = "选项 100–100 / 100 · 第 20 / 20 页";
const optionShare = (o, m) =>
  m.totalScore > 0
    ? Math.max(0, Math.min(1, (Number(o.score) || 0) / m.totalScore))
    : 0;

export function voteSummary(result, action) {
  if (action === "cast")
    return "投票成功 · 本次权重 " + num(result.weight) + " 分";
  if (action === "propose")
    return result.existing ? "提案已存在，已为你定位" : "提案已提交";
  return "投票结果";
}

function subtitleBlock(m, p, x, y) {
  const lines = m.descriptionLines || [];
  return {
    svg: lines.length
      ? '<g data-subtitle="true" data-description-part="' +
        (m.descriptionPart || 1) +
        '">' +
        lines
          .map((value, i) => txt(x, y + 22 + i * 31, value, 22, p.muted))
          .join("") +
        "</g>"
      : "",
    height: lines.length * 31,
  };
}

function footer(m, p, y, width = 840, x = 60) {
  const ended = countdownState(m.round, m.now).status !== "进行中",
    cards = [],
    notices = [],
    rules = [];
  const add = (section, key, title, text, extra = {}) => {
    const target =
      section === "notice" ? notices : section === "rules" ? rules : cards;
    target.push({ section, key, title, text, ...extra });
  };
  let personalSvg = "";
  if (m.personal) {
    const identity = m.result.viewer?.name
      ? block(m.result.viewer.name, x, y, width, 17, p.muted, 500)
      : { svg: "", height: 0 };
    personalSvg +=
      '<g data-footer-section="personal" data-personal-layout="strip">' +
      identity.svg;
    y += identity.height + (identity.height ? 15 : 0);
    const stats = [
      {
        key: "votesLeft",
        label: "剩余票数",
        value: num(m.mine.votesLeft),
        unit: "票",
      },
      {
        key: "weight",
        label: "每票权重",
        value: num(m.mine.weight),
        unit: "分 / 票",
      },
      {
        key: "voted",
        label: "已投选项",
        value: String(m.selected.size),
        unit: "项",
      },
      ...(m.round.allowProposals
        ? [
            {
              key: "proposalsLeft",
              label: "剩余提案",
              value: num(m.mine.proposalsLeft),
              unit: "次",
            },
          ]
        : []),
    ].filter((stat) => !ended || stat.key === "weight" || stat.key === "voted");
    const cellWidth = width / stats.length;
    for (const [i, stat] of stats.entries()) {
      const left = x + i * cellWidth,
        size = Math.min(
          30,
          Math.max(
            18,
            (cellWidth - 90) / Math.max(1, stat.value.length) / 0.62,
          ),
        );
      personalSvg +=
        '<g data-personal="compact" data-stat="' +
        stat.key +
        '" data-value="' +
        esc(stat.value) +
        '">' +
        txt(left, y + 17, stat.label, 16, p.muted) +
        txt(
          left,
          y + 57,
          stat.value,
          size,
          stat.key === "votesLeft" && m.mine.votesLeft > 0 ? p.op : p.ink,
          600,
        ) +
        txt(
          left + Math.max(28, stat.value.length * size * 0.62) + 8,
          y + 55,
          stat.unit,
          16,
          p.muted,
        ) +
        "</g>";
      if (i > 0)
        personalSvg +=
          '<path d="M' +
          (left - 22) +
          " " +
          (y + 4) +
          'v58" stroke="' +
          p.line +
          '"/>';
    }
    personalSvg += "</g>";
    y += 78;
  } else if (m.viewer) {
    const identity = block(m.result.viewer.name, x, y, width, 18, p.muted);
    personalSvg += identity.svg;
    y += identity.height + 16;
  }
  const needsBinding =
    m.result.viewer?.bound === false && m.round.allowUnbound === false;
  if (!ended && needsBinding)
    add("notice", "binding", "请先绑定角色", "群聊发送「绑定 角色名」");
  else if (!ended && m.mine.weightError)
    add(
      "notice",
      "weight-error",
      "暂时无法投票",
      "时长权重暂不可用，请稍后查询。",
      { color: p.op },
    );
  if (!ended && !needsBinding) {
    const next = m.options.findIndex((o) => !o.id || !m.selected.has(o.id)) + 1;
    const openCount = Number.isInteger(m.result.activeRoundCount)
      ? m.result.activeRoundCount
      : Array.isArray(m.result.rounds)
        ? m.result.rounds.filter(
            (r) => countdownState(r, m.now).status === "进行中",
          ).length
        : null;
    const single = openCount === 1;
    if (next && m.mine.votesLeft !== 0 && !m.mine.weightError)
      add(
        "commands",
        "vote",
        "",
        single ? "参与投票 " + next : "投票 " + m.round.title + " " + next,
      );
    if (m.round.allowProposals && m.mine.proposalsLeft !== 0)
      add(
        "commands",
        "propose",
        "",
        single ? "投票提案 内容" : "投票提案 " + m.round.title + " 内容",
      );
  }
  if (!ended && !["cast", "propose"].includes(m.action)) {
    const rules = [
      ...(Number.isFinite(m.round.maxVotesPerUser)
        ? ["每人最多 " + num(m.round.maxVotesPerUser) + " 票"]
        : []),
      ...(Number.isFinite(m.round.baseWeight)
        ? ["基础 " + num(m.round.baseWeight) + " 分 / 票"]
        : []),
      ...(m.round.weightRules || []).map(
        (r) =>
          "时长 " +
          ">=" +
          " " +
          num(r.threshold) +
          "h 加 " +
          num(r.weight) +
          " 分",
      ),
    ];
    if (rules.length) {
      const middle = Math.ceil(rules.length / 2);
      add("rules", "rules-main", "计票规则", rules.slice(0, middle), {
        size: 20,
      });
      if (middle < rules.length)
        add(
          "rules",
          "rules-extra",
          !(m.round.weightRules || []).length
            ? "每票基础分"
            : (m.round.weightRules || []).length <= 1
              ? "时长加权"
              : "计票规则（续）",
          rules.slice(middle),
          { size: 20 },
        );
    }
  }
  const gap = 12,
    cardWidth = cards.length === 1 ? width : (width - gap) / 2;
  let svg = personalSvg;
  for (const notice of notices) {
    const body = block(notice.text, x + 20, y + 34, width - 40, 21, p.ink);
    const height = body.height + 49;
    svg +=
      '<g data-footer-section="notice">' +
      rect(x, y, width, height, p.soft, 9, p.line) +
      txt(x + 20, y + 25, notice.title, 17, notice.color || p.theme, 600) +
      body.svg +
      "</g>";
    y += height + 14;
  }
  if (cards.length) {
    const rows = cards.map((card) => ({
      ...card,
      lines: wrap(card.text, 22, cardWidth - 44),
    }));
    const height = 32 + Math.max(...rows.map((card) => card.lines.length)) * 31;
    rows.forEach((card, i) => {
      const left = x + i * (cardWidth + gap);
      svg +=
        '<g data-footer-section="commands" data-command-card="' +
        card.key +
        '">' +
        rect(left, y, cardWidth, height, p.soft, 12, p.line) +
        card.lines
          .map((value, j) =>
            txt(left + 22, y + 40 + j * 31, value, 22, p.ink, 500),
          )
          .join("") +
        "</g>";
    });
    y += height + gap;
  }
  if (rules.length) {
    const values = rules.flatMap((rule) =>
      Array.isArray(rule.text) ? rule.text : [rule.text],
    );
    const body = block(
      values.join(" · "),
      x,
      y + 28,
      width,
      20,
      p.muted,
      400,
      1.5,
    );
    svg +=
      '<g data-footer-section="rules">' +
      line(x, y, width, p.line) +
      txt(x, y + 24, "计票规则", 17, p.theme, 600) +
      body.svg +
      "</g>";
    y += body.height + 42;
  }
  return { svg, end: y + 16 };
}
function paper(m, p, rows, pageInfo) {
  let s = rect(20, 20, 920, 3520, p.paper);
  let y = 56;
  s +=
    txt(60, y + 17, receiptTitle(m), 17, p.muted, 600) +
    txt(
      900,
      y + 17,
      countdownState(m.round, m.now).status,
      17,
      p.muted,
      400,
      "end",
    );
  y += 52;
  const title = block(m.round.title, 60, y, 494, 46, p.ink, 700),
    clock = calendar(m, p, 600, y, 300);
  const subtitle = subtitleBlock(m, p, 60, y + title.height + 10);
  s += title.svg + subtitle.svg + clock.svg;
  y +=
    Math.max(
      title.height + (subtitle.height ? subtitle.height + 10 : 0),
      clock.height,
    ) + 24;
  s += line(60, y, 840, p.ink);
  y += 26;
  s +=
    txt(
      60,
      y + 20,
      "选项与提案 · " + m.options.length + " 项",
      20,
      p.muted,
      600,
    ) +
    txt(
      900,
      y + 20,
      `合计 ${m.totalVotes} 票 · ${num(m.totalScore)} 分`,
      19,
      p.muted,
      400,
      "end",
    ) +
    txt(900, y + 47, "票数 / 得分 / 占比", 15, p.muted, 400, "end");
  y += 65;
  for (const { o, i } of rows) {
    const active = Boolean(o.id && m.current?.id === o.id),
      voted = Boolean(o.id && m.selected.has(o.id)),
      leading = m.leaders.has(o);
    const st = status(o, m);
    const title = block(o.text, 126, y + 12, 548, 27, p.ink, 600);
    const auth = block(author(o), 126, y + 15 + title.height, 548, 18, p.muted);
    const share = m.totalScore > 0 ? optionShare(o, m) * 100 : 0;
    const h = Math.max(
      leading ? 130 : 115,
      title.height + auth.height + (st ? 42 : 0) + 36,
    );
    s +=
      `<g data-option-index="${i + 1}" data-current="${active}" data-voted="${voted}" data-leading="${leading}" data-share="${num(optionShare(o, m) * 100)}">` +
      (voted || leading
        ? rect(
            60,
            y,
            840,
            h,
            voted ? p.opBg : p.leaderBg,
            8,
            leading ? p.leaderLine : "",
          )
        : "") +
      txt(
        72,
        y + 41,
        String(i + 1).padStart(2, "0"),
        22,
        voted ? p.op : p.muted,
        400,
      ) +
      (voted ? voteCheck(109, y + 33, p, 10) : "") +
      title.svg +
      auth.svg +
      txt(
        884,
        y + 43,
        `${num(o.votes)} / ${num(o.score)}`,
        Math.min(
          25,
          Math.floor(172 / `${num(o.votes)} / ${num(o.score)}`.length / 0.57),
        ),
        leading ? p.leader : voted ? p.op : p.ink,
        600,
        "end",
      ) +
      txt(
        884,
        y + 73,
        num(Math.round(share * 100) / 100) + "%",
        17,
        p.muted,
        400,
        "end",
      ) +
      leaderBadge(o, m, p, 884 - leaderBadgeWidth(m), y + 88);
    if (st)
      s += pill(
        st,
        126,
        y + 22 + title.height + auth.height,
        p.op,
        p.opBg,
        17,
      ).svg;
    s += line(60, y + h, 840, p.line) + "</g>";
    y += h + 12;
  }
  y += 16;
  const f = footer(m, p, y);
  s += f.svg;
  y = f.end;
  if (pageInfo) s += txt(900, y - 10, pageInfo, 16, p.muted, 400, "end");
  s = s.replace(
    rect(20, 20, 920, 3520, p.paper),
    rect(20, 20, 920, y - 20, p.paper),
  );
  return { svg: s, height: y + 20 };
}
function orbit(m, p, rows, pageInfo) {
  let s = rect(20, 20, 920, 3520, p.paper, 30);
  let y = 55;
  s +=
    txt(60, y + 20, receiptTitle(m), 18, p.theme, 600) +
    txt(
      900,
      y + 20,
      countdownState(m.round, m.now).status,
      18,
      p.muted,
      400,
      "end",
    );
  y += 55;
  const t = block(m.round.title, 60, y, 840, 44, p.ink, 700);
  const subtitle = subtitleBlock(m, p, 60, y + t.height + 10);
  s += t.svg + subtitle.svg;
  y += t.height + (subtitle.height ? subtitle.height + 10 : 0) + 25;
  const clock = calendar(m, p, 552, y + 17, 320),
    panelHeight = Math.max(182, clock.height + 35),
    total = num(m.totalScore),
    scoreSize = Math.min(
      64,
      Math.max(28, 420 / Math.max(total.length, 1) / 0.62),
    );
  s +=
    '<g data-summary="true" data-total-score="' +
    esc(total) +
    '">' +
    rect(60, y, 840, panelHeight, p.soft, 22) +
    txt(88, y + 35, "当前累计得分", 19, p.muted) +
    txt(88, y + 109, total, scoreSize, p.ink, 700) +
    txt(
      88,
      y + 150,
      m.totalVotes + " 票 · " + m.options.length + " 个选项",
      19,
      p.theme,
    ) +
    clock.svg +
    "</g>";
  y += panelHeight + 22;
  for (const { o, i } of rows) {
    const active = Boolean(o.id && m.current?.id === o.id),
      voted = Boolean(o.id && m.selected.has(o.id)),
      leading = m.leaders.has(o);
    const st = status(o, m);
    const label = block(o.text, 119, y + 14, 535, 26, p.ink, 600);
    const a = block(author(o), 119, y + 22 + label.height, 560, 18, p.muted);
    const h = Math.max(
      leading ? 160 : 0,
      label.height + a.height + 82 + (st ? 39 : 0),
    );
    s +=
      `<g data-option-index="${i + 1}" data-current="${active}" data-voted="${voted}" data-leading="${leading}" data-share="${num(optionShare(o, m) * 100)}">` +
      rect(
        60,
        y,
        840,
        h,
        voted ? p.opBg : leading ? p.leaderBg : p.soft,
        18,
        leading ? p.leaderLine : "",
      ) +
      circle(88, y + 36, 15, voted ? p.op : p.line) +
      txt(88, y + 42, i + 1, 16, voted ? "#22312b" : p.muted, 600, "middle") +
      (voted ? voteCheck(710, y + 35, p) : "") +
      label.svg +
      a.svg +
      txt(
        872,
        y + 47,
        num(o.score),
        Math.min(34, Math.floor(150 / num(o.score).length / 0.6)),
        leading ? p.leader : voted ? p.op : p.theme,
        700,
        "end",
      ) +
      txt(872, y + 76, num(o.votes) + " 票", 17, p.muted, 400, "end") +
      leaderBadge(o, m, p, 872 - leaderBadgeWidth(m), y + 88);
    if (st)
      s += pill(
        st,
        119,
        y + 30 + label.height + a.height,
        "#20332a",
        p.op,
        17,
      ).svg;
    const share = m.totalScore > 0 ? optionShare(o, m) : 0;
    const track = 696;
    s +=
      rect(87, y + h - 25, track, 7, p.line, 3.5) +
      rect(
        87,
        y + h - 25,
        track * share,
        7,
        leading ? p.leader : voted ? p.op : p.theme,
        3.5,
      ) +
      txt(
        872,
        y + h - 15,
        num(Math.round(share * 10000) / 100) + "%",
        17,
        p.muted,
        400,
        "end",
      ) +
      "</g>";
    y += h + 14;
  }
  y += 10;
  const f = footer(m, p, y);
  s += f.svg;
  y = f.end;
  if (pageInfo) s += txt(900, y - 10, pageInfo, 16, p.muted, 400, "end");
  s = s.replace(
    rect(20, 20, 920, 3520, p.paper, 30),
    rect(20, 20, 920, y - 20, p.paper, 30),
  );
  return { svg: s, height: y + 20 };
}
function grove(m, p, rows, pageInfo) {
  let s = rect(20, 20, 920, 3520, p.paper, 30),
    y = 44;
  const t = block(m.round.title, 75, y + 59, 810, 44, "#f6f8ef", 700),
    subtitle = subtitleBlock(
      m,
      { ...p, muted: "#e4ecdf" },
      75,
      y + 59 + t.height + 10,
    ),
    subtitleSpace = subtitle.height ? subtitle.height + 10 : 0,
    clock = calendar(m, p, 75, y + 84 + t.height + subtitleSpace, 810, {
      inverse: true,
    });
  const heroH = 84 + t.height + subtitleSpace + clock.height + 24;
  s +=
    rect(44, y, 872, heroH, p.theme, 24) +
    txt(
      75,
      y + 34,
      clock.status === "进行中" ? receiptTitle(m) : clock.status,
      17,
      "#dfe9da",
      600,
    ) +
    t.svg +
    subtitle.svg +
    clock.svg;
  y += heroH + 22;
  s +=
    txt(60, y + 26, "大家的提案", 27, p.ink, 600) +
    txt(
      900,
      y + 26,
      `${m.totalVotes} 票 · ${num(m.totalScore)} 分`,
      20,
      p.muted,
      400,
      "end",
    );
  y += 50;
  for (let k = 0; k < rows.length; k += 2) {
    const group = rows.slice(k, k + 2);
    const cards = group.map(({ o, i }, col) => {
      const x = 60 + col * 430,
        active = Boolean(o.id && m.current?.id === o.id),
        voted = Boolean(o.id && m.selected.has(o.id)),
        leading = m.leaders.has(o),
        st = status(o, m);
      const l = block(o.text, x + 26, y + 76, 358, 27, p.ink, 600);
      const a = block(author(o), x + 26, y + 88 + l.height, 358, 18, p.muted);
      const h = 178 + l.height + a.height;
      return { o, i, x, active, voted, leading, st, l, a, h };
    });
    const h = Math.max(...cards.map((c) => c.h));
    for (const c of cards) {
      const { o, i, x, active, voted, leading, st, l, a } = c;
      const share = m.totalScore > 0 ? optionShare(o, m) : 0;
      s +=
        `<g data-option-index="${i + 1}" data-current="${active}" data-voted="${voted}" data-leading="${leading}" data-share="${num(optionShare(o, m) * 100)}">` +
        rect(
          x,
          y,
          410,
          h,
          voted ? p.opBg : leading ? p.leaderBg : "#ffffff",
          24,
          leading ? p.leaderLine : "",
        ) +
        txt(
          x + 26,
          y + 47,
          String(i + 1).padStart(2, "0"),
          28,
          voted ? p.op : p.theme,
          600,
        ) +
        (voted ? voteCheck(x + 80, y + 37, p, 12) : "") +
        leaderBadge(o, m, p, x + 112, y + 20);
      if (st) {
        const v = pill(st, 0, 0, p.op, "#ead7e2", 17);
        s += `<g transform="translate(${x + 384 - v.width},${y + 20})">${v.svg}</g>`;
      }
      s +=
        l.svg +
        a.svg +
        txt(
          x + 26,
          y + h - 48,
          `${num(o.votes)} 票 · ${num(o.score)} 分`,
          Math.min(
            24,
            Math.floor(
              265 / `${num(o.votes)} 票 · ${num(o.score)} 分`.length / 0.68,
            ),
          ),
          leading ? p.leader : voted ? p.op : p.ink,
          600,
        ) +
        txt(
          x + 383,
          y + h - 48,
          num(Math.round(share * 10000) / 100) + "%",
          18,
          p.muted,
          400,
          "end",
        ) +
        rect(x + 26, y + h - 25, 358, 6, p.line, 3) +
        rect(
          x + 26,
          y + h - 25,
          358 * share,
          6,
          leading ? p.leader : voted ? p.op : p.theme,
          3,
        ) +
        "</g>";
    }
    y += h + 18;
  }
  y += 10;
  const f = footer(m, p, y);
  s += f.svg;
  y = f.end;
  if (pageInfo) s += txt(900, y - 10, pageInfo, 16, p.muted, 400, "end");
  s = s.replace(
    rect(20, 20, 920, 3520, p.paper, 30),
    rect(20, 20, 920, y - 20, p.paper, 30),
  );
  return { svg: s, height: y + 20 };
}
function ticket(m, p, rows, pageInfo) {
  let s = rect(34, 24, 892, 3520, p.paper),
    y = 64;
  s +=
    txt(72, y + 16, receiptTitle(m), 17, p.theme, 600) +
    txt(
      888,
      y + 16,
      countdownState(m.round, m.now).status,
      17,
      p.muted,
      400,
      "end",
    );
  y += 46;
  const title = block(m.round.title, 72, y, 472, 42, p.ink, 700),
    clock = calendar(m, p, 588, y, 300);
  const subtitle = subtitleBlock(m, p, 72, y + title.height + 10);
  s += title.svg + subtitle.svg + clock.svg;
  y +=
    Math.max(
      title.height + (subtitle.height ? subtitle.height + 10 : 0),
      clock.height,
    ) + 24;
  s +=
    line(34, y, 892, p.line, true) +
    circle(34, y, 12, p.bg) +
    circle(926, y, 12, p.bg);
  y += 26;
  s += line(72, y, 816, p.line, true);
  y += 35;
  s +=
    txt(72, y, "候选项目", 20, p.theme, 600) +
    txt(
      888,
      y,
      `${m.totalVotes} 票  /  ${num(m.totalScore)} 分`,
      20,
      p.muted,
      400,
      "end",
    );
  y += 23;
  for (const { o, i } of rows) {
    const active = Boolean(o.id && m.current?.id === o.id),
      voted = Boolean(o.id && m.selected.has(o.id)),
      leading = m.leaders.has(o);
    const st = status(o, m);
    const l = block(o.text, 151, y + 16, 497, 26, p.ink, 600);
    const a = block(author(o), 151, y + 23 + l.height, 497, 18, p.muted);
    const h = Math.max(
      leading ? 160 : 124,
      l.height + a.height + 43 + (st ? 35 : 0),
    );
    const share = m.totalScore > 0 ? optionShare(o, m) : 0;
    s +=
      `<g data-option-index="${i + 1}" data-current="${active}" data-voted="${voted}" data-leading="${leading}" data-share="${num(optionShare(o, m) * 100)}">` +
      (voted || leading
        ? rect(
            72,
            y,
            816,
            h,
            voted ? p.opBg : p.leaderBg,
            12,
            leading ? p.leaderLine : "",
          )
        : "") +
      txt(
        91,
        y + 42,
        String(i + 1).padStart(2, "0"),
        25,
        voted ? p.op : p.theme,
        600,
      ) +
      (voted ? voteCheck(134, y + 34, p, 9) : "") +
      l.svg +
      a.svg +
      txt(
        864,
        y + 43,
        `${num(o.votes)} 票`,
        24,
        voted ? p.op : p.ink,
        600,
        "end",
      ) +
      txt(
        864,
        y + 77,
        `${num(o.score)} 分`,
        leading ? 23 : 19,
        leading ? p.leader : p.muted,
        leading ? 700 : 400,
        "end",
      ) +
      txt(
        864,
        y + 105,
        num(Math.round(share * 10000) / 100) + "%",
        16,
        p.muted,
        400,
        "end",
      ) +
      leaderBadge(o, m, p, 864 - leaderBadgeWidth(m), y + 118);
    if (st)
      s += pill(st, 151, y + 30 + l.height + a.height, p.op, p.opBg, 17).svg;
    s += line(72, y + h + 10, 816, p.line, true) + "</g>";
    y += h + 26;
  }
  y += 10;
  const f = footer(m, p, y, 816, 72);
  s += f.svg;
  y = f.end + 10;
  if (pageInfo) s += txt(888, y - 20, pageInfo, 16, p.muted, 400, "end");
  let teeth = "";
  for (let x = 34; x < 926; x += 28) teeth += `M${x} ${y - 10}l14 10 14-10`;
  s += `<path d="${teeth}" fill="${p.bg}"/>`;
  s = s.replace(
    rect(34, 24, 892, 3520, p.paper),
    rect(34, 24, 892, y - 24, p.paper),
  );
  return { svg: s, height: y + 20 };
}

function overview(result, p, key, now) {
  const rounds = result.rounds || [],
    cards = rounds.slice(0, 20).map((round, i) => {
      const m = model({ ...result, round }, "list", now),
        title = block(i + 1 + ". " + round.title, 80, 0, 460, 28, p.ink, 700),
        clock = calendar(m, p, 560, 5, 300);
      let y = title.height + 12,
        s = title.svg;
      const add = (value, size = 20, color = p.muted) => {
        const b = block(value, 80, y, 460, size, color);
        s += b.svg;
        y += b.height + 7;
      };
      add(
        countdownState(round, now).status +
          " · " +
          m.options.length +
          " 个选项 · " +
          m.totalVotes +
          " 票",
      );
      if (m.personal) {
        add(
          (m.selected.size ? "已投 " + m.selected.size + " 项" : "尚未投票") +
            (clock.status === "进行中"
              ? " · 剩余 " + num(m.mine.votesLeft) + " 票"
              : "") +
            " · 权重 " +
            num(m.mine.weight) +
            " 分",
          20,
          p.theme,
        );
        const indices = m.options.flatMap((o, index) =>
          m.selected.has(o.id) ? [index + 1] : [],
        );
        if (indices.length) add("已投选项：" + indices.join("、"));
        if (round.allowProposals && clock.status === "进行中")
          add(
            "已提案 " +
              num(m.mine.myProposals) +
              " 项 · 剩余提案 " +
              num(m.mine.proposalsLeft) +
              " 次",
          );
        else if (m.mine.myProposals > 0)
          add("已提案 " + num(m.mine.myProposals) + " 项");
      }
      const height = Math.max(y, clock.height + 16) + 20;
      return {
        svg: rect(60, -10, 840, height, p.soft, p.radius) + s + clock.svg,
        height: height + 20,
      };
    });
  const heading = block(
    rounds.length
      ? "共 " +
          rounds.length +
          " 轮投票" +
          (rounds.length > 20 ? "，显示前 20 轮" : "")
      : "当前没有可查看的投票。",
    60,
    108,
    840,
    28,
    p.ink,
    700,
  );
  const identity =
    rounds.length && result.viewer?.name
      ? block(
          result.viewer.name,
          60,
          108 + heading.height + 12,
          840,
          21,
          p.theme,
          600,
        )
      : { svg: "", height: 0 };
  const top = 150 + heading.height + identity.height,
    groups = [];
  let group = [],
    height = top;
  for (const card of cards) {
    if (group.length && height + card.height > PAGE_HEIGHT - 140) {
      groups.push(group);
      group = [];
      height = top;
    }
    group.push(card);
    height += card.height;
  }
  if (group.length || !groups.length) groups.push(group);
  return {
    pages: groups.map((rows, i) => {
      let y = top,
        s =
          rect(20, 20, 920, PAGE_HEIGHT - 40, p.paper, p.radius) +
          txt(60, 74, "玩家投票", 24, p.muted, 600) +
          heading.svg +
          identity.svg;
      for (const card of rows) {
        s += '<g transform="translate(0,' + y + ')">' + card.svg + "</g>";
        y += card.height;
      }
      const help = block(
        rounds.length ? "查看详情  ·  投票 轮次编号或名称" : "",
        60,
        y + 12,
        840,
        21,
        p.theme,
      );
      s += help.svg;
      y += help.height + (groups.length > 1 ? 100 : 60);
      if (groups.length > 1)
        s += txt(
          900,
          y - 36,
          "第 " + (i + 1) + " / " + groups.length + " 页",
          18,
          p.muted,
          400,
          "end",
        );
      s = s.replace(
        rect(20, 20, 920, PAGE_HEIGHT - 40, p.paper, p.radius),
        rect(20, 20, 920, y - 40, p.paper, p.radius),
      );
      return shell(p, Math.ceil(y), s, key);
    }),
  };
}

export function buildVotePages({
  result = {},
  action = "list",
  theme = "pixel",
  accent = "",
  optionsPerPage = 20,
  showDescription = true,
  now = Date.now(),
}) {
  const key = themeDesigns[theme] || "grove",
    p = { ...voteDesigns[key] },
    renderer = { paper, orbit, grove, ticket }[key];
  if (/^#[0-9a-f]{6}$/i.test(accent)) p.theme = accent;
  const rounds = result.round ? [result.round] : result.rounds || [];
  if (!rounds.length || (!result.round && rounds.length > 1))
    return overview(result, p, key, now);
  const m = model({ ...result, round: rounds[0] }, action, now),
    groups = [];
  const limit = Number.isInteger(optionsPerPage)
    ? Math.min(30, Math.max(6, optionsPerPage))
    : 20;
  const measure = (page) =>
    renderer(
      { ...m, ...page, descriptionOnly: !page.rows.length },
      p,
      page.rows,
      PAGE_LABEL_RESERVE,
    ).height;
  groups.push({ rows: [], descriptionLines: [], descriptionPart: 1 });
  const description =
    showDescription && m.round.description
      ? wrap(
          m.round.description,
          22,
          { paper: 494, orbit: 840, grove: 810, ticket: 472 }[key],
        )
      : [];
  for (const value of description) {
    let page = groups.at(-1);
    if (
      measure({
        ...page,
        descriptionLines: [...page.descriptionLines, value],
      }) > PAGE_HEIGHT
    ) {
      page = {
        rows: [],
        descriptionLines: [],
        descriptionPart: page.descriptionPart + 1,
      };
      groups.push(page);
    }
    page.descriptionLines.push(value);
    if (measure(page) > PAGE_HEIGHT)
      throw new Error("投票说明超出图片高度限制");
  }
  for (let i = 0; i < m.options.length; i++) {
    let page = groups.at(-1),
      next = { o: m.options[i], i };
    if (
      page.rows.length >= limit ||
      measure({ ...page, rows: [...page.rows, next] }) > PAGE_HEIGHT
    ) {
      page = { rows: [], descriptionLines: [], descriptionPart: 1 };
      groups.push(page);
    }
    page.rows.push(next);
    if (measure(page) > PAGE_HEIGHT)
      throw new Error("单个投票选项超出图片高度限制");
  }
  if (groups.length > 20) throw new Error("投票内容超出 20 页图片限制");
  return {
    pages: groups.map((page, i) => {
      const range = page.rows.length
        ? "选项 " +
          (page.rows[0].i + 1) +
          "–" +
          (page.rows.at(-1).i + 1) +
          " / " +
          m.options.length
        : page.descriptionLines.length
          ? "投票说明"
          : "暂无选项";
      const built = renderer(
        { ...m, ...page, descriptionOnly: !page.rows.length },
        p,
        page.rows,
        groups.length > 1
          ? range + " · 第 " + (i + 1) + " / " + groups.length + " 页"
          : "",
      );
      return shell(p, Math.ceil(built.height), built.svg, key);
    }),
  };
}
export function registerVoteRendering(ctx, settings) {
  return ctx.inject(["qqRenderer"], (c) => {
    if (!c.qqRenderer.registerTemplate) return;
    return c.qqRenderer.registerTemplate("vote/results", {
      owner: "vote",
      build: (options) => buildVotePages({ ...settings?.config, ...options }),
    });
  });
}
export async function presentVote(
  ctx,
  result,
  { action, signal } = {},
  settings,
) {
  let renderer;
  try {
    renderer = ctx.get("qqRenderer");
  } catch {}
  if (
    settings?.config.enabled === false ||
    !renderer?.config?.enabled ||
    !renderer.registerTemplate
  )
    return null;
  return renderer.render("vote/results", { result, action, signal });
}
