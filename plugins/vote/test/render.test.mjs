import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { buildVotePages } from "../render.js";

test("midnight feedback retains the entire score and calendar summary in every response", async () => {
  const now = Date.parse("2026-11-29T06:29:00Z");
  const current = {
    id: "summary",
    title: "下一轮世界",
    description: "投票说明继续作为顶部副标题",
    status: "open",
    endAt: "2026-11-30T04:00:00Z",
    maxVotesPerUser: 1,
    baseWeight: 1,
    allowProposals: true,
    my: { votesLeft: 0, weight: 1.5, votedOptions: ["b"], proposalsLeft: 0 },
    options: [
      { id: "a", text: "世界A", votes: 3, score: 4.5 },
      { id: "b", text: "世界B", votes: 2, score: 3 },
      { id: "c", text: "世界C", votes: 1, score: 1 },
    ],
  };
  for (const action of ["list", "cast", "propose"]) {
    const svg = buildVotePages({
      theme: "space",
      result: { round: current, activeRoundCount: 1 },
      action,
      now,
    }).pages[0];
    assert.match(svg, /data-summary="true" data-total-score="8.5"/);
    assert.match(svg, /当前累计得分/);
    assert.match(svg, /6 票 · 3 个选项/);
    for (const [unit, value] of [
      ["days", "00"],
      ["hours", "21"],
      ["minutes", "31"],
    ])
      assert.match(
        svg,
        new RegExp(`data-time-unit="${unit}" data-time-value="${value}"`),
      );
    assert.match(svg, /截止 2026-11-30 12:00（北京时间）/);
    assert.ok(
      svg.indexOf('data-subtitle="true"') < svg.indexOf('data-summary="true"'),
    );
    assert.ok(
      svg.indexOf('data-summary="true"') < svg.indexOf('data-option-index="1"'),
    );
    assert.match(svg, /data-personal-layout="strip"/);
    assert.doesNotMatch(svg, /data-command-card=/);
    await sharp(Buffer.from(svg)).png().toBuffer();
  }
  const ended = buildVotePages({
    theme: "space",
    result: { round: current },
    now: Date.parse(current.endAt),
  }).pages[0];
  assert.match(ended, /data-summary="true"/);
  assert.match(ended, /已结束/);
  assert.match(ended, /截止 2026-11-30 12:00/);
  assert.doesNotMatch(ended, /data-time-unit=|未用票数|剩余提案/);
  const unbounded = buildVotePages({
    theme: "space",
    result: { round: { ...current, endAt: null } },
    now,
  }).pages[0];
  assert.match(unbounded, /data-summary="true"/);
  assert.match(unbounded, /长期有效/);
  assert.doesNotMatch(unbounded, /未设置截止时间|data-time-unit=/);
});

const round = {
  id: "public-round",
  title: "地图 <A&B>",
  description: "选择下个世界的玩法",
  status: "open",
  options: [
    { text: "专家", votes: 5, score: 7.5 },
    { text: "普通", votes: 0, score: 0 },
  ],
};
test("vote owns escaped cards, charts and complete pagination without importing the engine", async () => {
  for (const theme of ["space", "pixel", "cream", "mist"]) {
    const { pages, text } = buildVotePages({ result: { round }, theme });
    assert.equal(text, undefined);
    assert.equal(pages.length, 1);
    assert.match(pages[0], /地图 &lt;A&amp;B&gt;/);
    assert.match(pages[0], /data-option-index="1"[^>]*data-share="100"/);
    assert.match(pages[0], /data-option-index="2"[^>]*data-share="0"/);
    assert.match(pages[0], /7.5/);
    assert.match(pages[0], /专家/);
    assert.match(pages[0], /普通/);
    const image = await sharp(Buffer.from(pages[0])).png().toBuffer();
    const metadata = await sharp(image).metadata();
    assert.equal(metadata.width, 960);
    assert.ok(metadata.height <= 1280);
  }
  const long = {
    ...round,
    options: Array.from({ length: 100 }, (_, i) => ({
      text: (`编号${i}：` + "长选项".repeat(25)).slice(0, 50),
      votes: i,
      score: i * 1.5,
    })),
  };
  const result = buildVotePages({ result: { round: long } });
  assert.ok(
    result.pages.length >= 5,
    "long options respect both the 20-option limit and height budget",
  );
  let next = 1;
  for (const [i, page] of result.pages.entries()) {
    assert.ok(Number(/height="(\d+)"/.exec(page)[1]) <= 3600);
    assert.match(
      page,
      /地图 &lt;A&amp;B&gt;/,
      "every page repeats the round context",
    );
    const range = /选项 (\d+)–(\d+) \/ 100/.exec(page);
    assert.equal(Number(range[1]), next);
    assert.ok(Number(range[2]) - next < 20);
    next = Number(range[2]) + 1;
  }
  for (let i = 0; i < 100; i++)
    assert.ok(result.pages.join("").includes(`编号${i}：`));
  assert.equal(next, 101);
});

test("all voted options have checks and color, and the current weight badge stays on its option", async () => {
  const options = Array.from({ length: 40 }, (_, i) => ({
    id: "choice-" + i,
    text: i === 39 ? "专家 <灾厄> & 建筑服" : "旧选项" + i,
    votes: 1,
    score: 2.5,
  }));
  const result = {
    round: {
      ...round,
      options,
      maxVotesPerUser: 3,
      baseWeight: 1,
      my: {
        votesLeft: 1,
        votedOptions: [options[0].id, options[39].id],
        weight: 2.5,
      },
    },
    viewer: { name: "星夜", bound: true },
    weight: 2.5,
    castOption: { ...options[39], index: 40 },
  };
  for (const theme of ["mist", "space", "cream", "pixel"]) {
    const { pages } = buildVotePages({ theme, result, action: "cast" });
    assert.ok(pages.length > 1);
    for (const page of pages) {
      assert.match(page, /星夜/);
      assert.doesNotMatch(page, /投票已记录|本次投给|本次计入|此前已投/);
      assert.ok((await sharp(Buffer.from(page)).metadata()).height <= 3600);
    }
    const combined = pages.join("");
    assert.match(
      combined,
      /data-option-index="1" data-current="false" data-voted="true"/,
    );
    assert.match(
      combined,
      /data-option-index="40" data-current="true" data-voted="true"/,
    );
    assert.match(combined, /专家 &lt;灾厄&gt; &amp; 建筑服/);
    assert.equal((combined.match(/data-vote-check="true"/g) || []).length, 2);
    assert.equal((combined.match(/\+2.5 分/g) || []).length, 1);
    assert.ok(
      combined.indexOf("+2.5 分") > combined.indexOf('data-option-index="40"'),
    );
  }
});
test("vote styles control accent, descriptions and whole-option page sizes independently", () => {
  const result = {
    round: {
      ...round,
      options: Array.from({ length: 13 }, (_, i) => ({
        text: "独立选项" + i,
        votes: i,
        score: i,
      })),
    },
  };
  const built = buildVotePages({
    result,
    optionsPerPage: 6,
    theme: "cream",
    accent: "#123456",
    showDescription: false,
  });
  assert.equal(built.pages.length, 3);
  assert.match(built.pages[0], /#123456/);
  assert.doesNotMatch(built.pages.join(""), /选择下个世界的玩法/);
  for (const [i, page] of built.pages.entries())
    for (let n = i * 6; n < Math.min(13, (i + 1) * 6); n++)
      assert.ok(page.includes("独立选项" + n));
});

test("multiline descriptions paginate within the image budget without losing lines or option cards", async () => {
  for (const description of [
    Array(120).fill("述").join("\n"),
    "首行" + "\n".repeat(296) + "尾行",
  ]) {
    assert.ok(description.length <= 300, "description is valid store input");
    const { pages } = buildVotePages({
      result: { round: { ...round, description } },
    });
    assert.ok(pages.length > 1);
    for (const [i, page] of pages.entries()) {
      const image = await sharp(Buffer.from(page)).png().toBuffer();
      const metadata = await sharp(image).metadata();
      assert.ok(
        metadata.height <= 3600,
        "headers, description and options share the page height budget",
      );
      assert.match(page, /地图 &lt;A&amp;B&gt;/);
      assert.ok(page.includes(`第 ${i + 1} / ${pages.length} 页`));
      assert.doesNotMatch(page, /选项 1–0/);
    }
    const combined = pages.join("");
    assert.equal((combined.match(/data-option-index="1"/g) || []).length, 1);
    assert.equal((combined.match(/data-option-index="2"/g) || []).length, 1);
    if (description.includes("述"))
      assert.equal((combined.match(/>述<\/text>/g) || []).length, 120);
    else {
      assert.match(combined, /首行/);
      assert.match(combined, /尾行/);
    }
    assert.match(combined, /data-description-part="\d+"/);
  }
});

test("empty, overview, vote and proposal images contain only public result data", () => {
  assert.match(buildVotePages({ result: { rounds: [] } }).pages[0], /当前没有/);
  assert.match(
    buildVotePages({ result: { round: { ...round, archived: true } } })
      .pages[0],
    /已归档/,
  );
  const rounds = Array.from({ length: 1000 }, (_, i) => ({
    ...round,
    title: "轮次" + i,
  }));
  const overview = buildVotePages({ result: { rounds } }).pages.join("");
  assert.match(overview, /共 1000 轮/);
  assert.doesNotMatch(overview, /轮次20|专家/);
  const result = {
    round: { ...round, my: { votesLeft: 1 } },
    weight: 3,
    qq: "private-qq",
    username: "private-user",
    secret: "never-display",
  };
  assert.doesNotMatch(
    buildVotePages({ result, action: "cast" }).pages[0],
    /投票已记录|本次投给/,
  );
  assert.doesNotMatch(
    buildVotePages({ result, action: "propose" }).pages[0],
    /提案已提交|本次提案/,
  );
  assert.doesNotMatch(
    buildVotePages({ result }).pages.join(""),
    /private-qq|private-user|never-display/,
  );
});

test("every theme and page exposes only the invoking voter state on round and overview queries", () => {
  const current = {
    ...round,
    title: "个人轮次",
    options: Array.from({ length: 40 }, (_, i) => ({
      id: "o" + i,
      text: "选项" + i,
      votes: i,
      score: i,
    })),
    my: {
      votedOptions: ["o1", "o39"],
      votesLeft: 1,
      proposalsLeft: 2,
      weight: 1.5,
    },
  };
  for (const theme of ["mist", "space", "cream", "pixel"]) {
    const single = buildVotePages({
      theme,
      result: { round: current, viewer: { name: "测试玩家", bound: true } },
    });
    assert.ok(single.pages.length > 1);
    for (const page of single.pages) {
      assert.match(page, /测试玩家/);
      assert.match(page, /data-personal="compact"/);
      assert.match(page, /data-stat="votesLeft"/);
    }
    const overview = buildVotePages({
      theme,
      result: {
        viewer: { name: "测试玩家", bound: false },
        rounds: [
          current,
          {
            ...current,
            id: "r2",
            title: "第二轮",
            my: { ...current.my, votedOptions: [], votesLeft: 3 },
          },
        ],
      },
    });
    assert.match(overview.pages.join(""), />测试玩家</);
    assert.doesNotMatch(
      overview.pages.join(""),
      /查看者：|已投选项：暂无|查询：投票/,
    );
    assert.match(overview.pages.join(""), /已投选项：2、40/);
    assert.match(overview.pages.join(""), /尚未投票/);
    assert.match(overview.pages.join(""), /剩余 3 票/);
  }
});

test("image instructions use the actual round title and explain participation without separate captions", () => {
  const open = buildVotePages({
    result: { round: { ...round, allowProposals: true } },
  });
  assert.equal(open.text, undefined);
  assert.match(open.pages[0], /投票 地图 &lt;A&amp;B&gt; 1/);
  assert.match(open.pages[0], /投票提案 地图 &lt;A&amp;B&gt; 内容/);
  for (const patch of [{ status: "closed" }, { archived: true }]) {
    const page = buildVotePages({ result: { round: { ...round, ...patch } } })
      .pages[0];
    assert.match(page, patch.archived ? /已归档/ : /已结束/);
    assert.doesNotMatch(page, /结果已保留|无法投票或提交提案/);
    assert.doesNotMatch(page, /投第 1 项/);
  }
  const disabled = buildVotePages({
    result: { round: { ...round, allowProposals: false } },
  }).pages[0];
  assert.doesNotMatch(disabled, /提交提案：/);
});

test("personal result images highlight selected options and preserve guide layout on every long page", async () => {
  const current = {
    ...round,
    title: "长轮次".repeat(20),
    allowProposals: true,
    options: Array.from({ length: 100 }, (_, i) => ({
      id: "o" + i,
      text: ("长选项" + i).repeat(10).slice(0, 50),
      votes: i,
      score: i,
    })),
    my: { votedOptions: ["o0", "o99"], votesLeft: 3, proposalsLeft: 2 },
  };
  const { pages } = buildVotePages({
    result: { round: current, weight: 2.5 },
    action: "cast",
  });
  for (const page of pages) {
    assert.doesNotMatch(page, /本次投给|此前已投/);
    assert.match(page, /data-stat="votesLeft" data-value="3"/);
    assert.match(page, /data-stat="voted" data-value="2"/);
    assert.match(page, /data-stat="proposalsLeft" data-value="2"/);
    assert.match(page, /剩余票数|未用票数/);
    const metadata = await sharp(Buffer.from(page)).metadata();
    assert.ok(metadata.height <= 3600);
    assert.ok(
      [...page.matchAll(/<text[^>]* y="([\d.]+)"/g)].every(
        (match) => Number(match[1]) < metadata.height,
      ),
      "every text baseline stays inside the image",
    );
  }
  assert.match(pages[0], /data-option-index="1"[^>]*data-voted="true"/);
  assert.match(pages.at(-1), /data-option-index="100"[^>]*data-voted="true"/);
});

test("theme layouts preserve real rules, part-of-total percentages, anonymous proposals and exhausted quotas", async () => {
  const current = {
    ...round,
    createdAt: "2026-11-03T12:00:00Z",
    maxVotesPerUser: 2,
    baseWeight: 1,
    allowUnbound: false,
    allowProposals: true,
    maxProposalsPerUser: 1,
    weightRules: [
      { field: "playtime_hours", op: ">=", threshold: 10, weight: 0.5 },
    ],
    options: [
      { id: "a", text: "经典", score: 36, votes: 24 },
      { id: "b", text: "专家", score: 22.5, votes: 15 },
      {
        id: "c",
        text: "自定义",
        score: 13.5,
        votes: 9,
        type: "custom",
        anonymous: true,
        proposer: "never-leak",
      },
    ],
    my: {
      votesLeft: 0,
      votedOptions: ["a", "b"],
      weight: null,
      proposalsLeft: 0,
    },
  };
  for (const [theme, layout] of [
    ["mist", "paper"],
    ["space", "orbit"],
    ["cream", "ticket"],
    ["pixel", "grove"],
  ]) {
    const page = buildVotePages({
      theme,
      action: "cast",
      result: { round: current, weight: 1.5, castOption: current.options[0] },
    }).pages[0];
    assert.match(page, new RegExp(`data-layout="${layout}"`));
    assert.match(page, /data-share="50"/);
    assert.match(page, /data-share="31.25"/);
    assert.match(page, /data-share="18.75"/);
    const query = buildVotePages({ theme, result: { round: current } })
      .pages[0];
    assert.match(query, /每人最多 2 票/);
    assert.match(query, /基础 1 分/);
    assert.match(query, /&gt;= 10h 加 0.5 分/);
    assert.match(page, /匿名提案/);
    assert.match(page, /\+1.5 分/);
    assert.match(page, /data-stat="votesLeft" data-value="0"/);
    assert.doesNotMatch(
      page,
      /投票额度已用完|提案额度已用完|基础 1 分|时长 &gt;=/,
    );
    assert.doesNotMatch(page, /never-leak|参与投票 地图/);
    assert.doesNotMatch(
      page,
      /每票 0 分|权重 0 分/,
      "unknown weight is never fabricated",
    );
    await sharp(Buffer.from(page)).png().toBuffer();
  }
});

test("all themes retain every option and description within page limits under maximum valid rule density", async () => {
  const current = {
    ...round,
    title: "长标题".repeat(20),
    maxVotesPerUser: 100,
    baseWeight: 1,
    allowProposals: true,
    maxProposalsPerUser: 100,
    description: "首行" + "\n".repeat(296) + "尾行",
    weightRules: Array.from({ length: 30 }, () => ({
      field: "playtime_hours",
      op: ">=",
      threshold: 100000000,
      weight: 1000000,
    })),
    options: Array.from({ length: 100 }, (_, i) => ({
      id: "o" + i,
      text: ("选项" + i + "很长").padEnd(50, "长"),
      votes: 100,
      score: 1000000000,
    })),
    my: {
      votesLeft: 0,
      votedOptions: Array.from({ length: 100 }, (_, i) => "o" + i),
      weight: 30000001,
      proposalsLeft: 100,
    },
  };
  for (const theme of ["mist", "space", "cream", "pixel"]) {
    const { pages } = buildVotePages({
      theme,
      action: "list",
      optionsPerPage: 30,
      result: {
        round: current,
        weight: 30000001,
        viewer: { name: "长".repeat(32), bound: true },
        castOption: { ...current.options[99], index: 100 },
      },
    });
    assert.ok(pages.length <= 20, theme + " respects engine page limit");
    for (const page of pages)
      assert.ok(
        (await sharp(Buffer.from(page)).metadata()).height <= 3600,
        theme + " fits height",
      );
    const combined = pages.join("");
    assert.equal((combined.match(/data-option-index=/g) || []).length, 100);
    assert.match(combined, /首行/);
    assert.match(combined, /尾行/);
  }
});

test("compact feedback removes repeated rules, unavailable commands and single-page chrome", async () => {
  const current = {
    ...round,
    title: "下个档玩什么",
    baseWeight: 1,
    maxVotesPerUser: 1,
    allowProposals: true,
    maxProposalsPerUser: 1,
    description: "这是一段只需要在查询时阅读的背景说明",
    weightRules: [{ op: ">=", threshold: 50, weight: 0.5 }],
    my: { votesLeft: 0, votedOptions: ["b"], proposalsLeft: 0, weight: 1.5 },
    options: [
      { id: "a", text: "斯派克大陆", score: 1.5, votes: 1 },
      { id: "b", text: "小行星水世界", score: 1, votes: 1 },
    ],
  };
  const built = buildVotePages({
    theme: "space",
    result: { round: current, weight: 1, castOption: current.options[1] },
    action: "cast",
  });
  const svg = built.pages[0];
  assert.match(svg, /投票成功|\+1 分/);
  assert.match(svg, /data-stat="votesLeft" data-value="0"/);
  assert.match(svg, /data-stat="weight" data-value="1.5"/);
  assert.match(svg, /data-subtitle="true"/);
  assert.doesNotMatch(svg, /第 1 \/ 1 页|COMMUNITY VOTE|发起 |投票：|提案：/);
  assert.ok(
    (await sharp(Buffer.from(svg)).metadata()).height < 1000,
    "two-option feedback remains compact",
  );
  for (const theme of ["space", "mist", "pixel", "cream"]) {
    const query = buildVotePages({
      theme,
      result: { round: current },
    }).pages.join("");
    assert.match(query, /背景说明/);
    assert.match(query, /&gt;= 50h 加 0.5 分/);
    const blocked = buildVotePages({
      theme,
      result: {
        round: { ...current, allowUnbound: false },
        viewer: { name: "测试玩家", bound: false },
      },
    }).pages.join("");
    assert.match(blocked, /请先绑定角色/);
    assert.match(blocked, /群聊发送「绑定 角色名」/);
    assert.doesNotMatch(blocked, /data-command-card=/);
  }
});

test("reply footers present instructions, rules and descriptions as styled sections in every theme", async () => {
  const current = {
    ...round,
    maxVotesPerUser: 2,
    baseWeight: 1,
    allowProposals: true,
    weightRules: [{ op: ">=", threshold: 50, weight: 0.5 }],
    description: "由大家决定下一次冒险的世界。",
  };
  for (const theme of ["space", "mist", "pixel", "cream"]) {
    const svg = buildVotePages({ theme, result: { round: current } }).pages[0];
    assert.match(svg, /data-subtitle="true"/);
    assert.doesNotMatch(svg, /data-footer-section="description"/);
    assert.ok(
      svg.indexOf('data-subtitle="true"') <
        svg.indexOf('data-option-index="1"'),
    );
    assert.match(svg, /data-footer-section="commands"/);
    assert.match(svg, /data-command-card="vote"/);
    assert.match(svg, /data-command-card="propose"/);
    assert.match(svg, /data-footer-section="rules"/);
    assert.match(svg, /font-size="22"[^>]*>由大家决定/);
    assert.match(svg, /font-size="20"[^>]*>每人最多 2 票/);
    for (const rect of svg.matchAll(
      /<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/g,
    ))
      assert.ok(
        Number(rect[1]) + Number(rect[2]) <= 960,
        "styled sections fit inside the image width",
      );
    await sharp(Buffer.from(svg)).png().toBuffer();
    const ended = buildVotePages({
      theme,
      result: { round: { ...current, status: "closed" } },
    }).pages[0];
    assert.match(ended, /已结束/);
    assert.doesNotMatch(ended, /结果已保留|data-footer-section="notice"/);
    assert.doesNotMatch(ended, /data-command-card=/);
  }
});

test("single active round uses the short cast command and multiple or unknown rounds remain explicit", () => {
  const current = {
    ...round,
    maxVotesPerUser: 1,
    baseWeight: 1,
    allowProposals: true,
  };
  for (const theme of ["space", "mist", "pixel", "cream"]) {
    const single = buildVotePages({
      theme,
      result: { round: current, activeRoundCount: 1 },
    }).pages[0];
    assert.match(single, /参与投票 1/);
    assert.match(single, /投票提案 内容/);
    assert.doesNotMatch(single, /投票 地图 &lt;A&amp;B&gt; 1/);
    for (const activeRoundCount of [2, undefined]) {
      const multiple = buildVotePages({
        theme,
        result: { round: current, activeRoundCount },
      }).pages[0];
      assert.match(multiple, /投票 地图 &lt;A&amp;B&gt; 1/);
      assert.match(multiple, /投票提案 地图 &lt;A&amp;B&gt; 内容/);
    }
  }
});

test("subtitles precede options in queries and action responses, and exhausted personal stats remain explicit", () => {
  const current = {
    ...round,
    description: "副标题必须始终放在问题下面",
    allowProposals: true,
    my: { votesLeft: 0, votedOptions: ["b"], proposalsLeft: 0, weight: 1.5 },
    options: [
      { id: "a", text: "经典", votes: 0, score: 0 },
      { id: "b", text: "专家", votes: 1, score: 1.5 },
    ],
  };
  for (const theme of ["space", "mist", "pixel", "cream"])
    for (const action of ["list", "cast", "propose"]) {
      const svg = buildVotePages({
        theme,
        action,
        result: { round: current, activeRoundCount: 1 },
      }).pages[0];
      assert.ok(
        svg.indexOf("副标题必须始终") < svg.indexOf('data-option-index="1"'),
      );
      for (const [key, value] of [
        ["votesLeft", "0"],
        ["weight", "1.5"],
        ["voted", "1"],
        ["proposalsLeft", "0"],
      ])
        assert.match(
          svg,
          new RegExp(`data-stat="${key}" data-value="${value}"`),
        );
      assert.doesNotMatch(svg, /data-footer-section="description"/);
      const footer = svg.slice(
        svg.indexOf("data-footer-section="),
        svg.indexOf('data-footer-section="commands"'),
      );
      const positions = [
        ...footer.matchAll(/<rect x="([\d.]+)"[^>]*width="([\d.]+)"/g),
      ].map((m) => Number(m[1]));
      assert.match(svg, /data-personal-layout="strip"/);
      assert.deepEqual(
        positions,
        [],
        "personal statistics do not create a grid of cards",
      );
    }
});

test("only the vote and proposal instructions use half-width cards; statistics and rules stay unboxed", () => {
  for (const theme of ["space", "mist", "pixel", "cream"]) {
    const current = {
      ...round,
      maxVotesPerUser: 2,
      baseWeight: 1,
      allowProposals: true,
      my: { votesLeft: 1, weight: 1.5, votedOptions: [], proposalsLeft: 1 },
    };
    const svg = buildVotePages({
      theme,
      result: { round: current, activeRoundCount: 1 },
    }).pages[0];
    const personal = svg.slice(
      svg.indexOf('data-footer-section="personal"'),
      svg.indexOf('data-footer-section="commands"'),
    );
    const rules = svg.slice(svg.indexOf('data-footer-section="rules"'));
    assert.match(personal, /data-personal-layout="strip"/);
    assert.doesNotMatch(personal, /<rect/);
    assert.doesNotMatch(rules, /<rect/);
    assert.equal((svg.match(/data-command-card=/g) || []).length, 2);
    assert.match(svg, /参与投票 1/);
    assert.match(svg, /每票权重/);
    const commands = svg.slice(
      svg.indexOf('data-footer-section="commands"'),
      svg.indexOf('data-footer-section="rules"'),
    );
    assert.equal((commands.match(/<rect/g) || []).length, 2);
  }
});

test("show only available commands for personal quotas and unselected options", () => {
  for (const theme of ["space", "mist", "pixel", "cream"])
    for (const activeRoundCount of [1, 2])
      for (const quotas of [
        [1, 1],
        [0, 1],
        [1, 0],
        [0, 0],
      ]) {
        const current = {
          ...round,
          allowProposals: true,
          my: {
            votesLeft: quotas[0],
            proposalsLeft: quotas[1],
            weight: 1.5,
            votedOptions: ["a", "b"],
          },
          options: [
            { id: "a", text: "经典", votes: 1, score: 1.5 },
            { id: "b", text: "专家", votes: 1, score: 1.5 },
          ],
        };
        for (const action of ["list", "cast", "propose"]) {
          const svg = buildVotePages({
            theme,
            action,
            result: { round: current, activeRoundCount },
          }).pages[0];
          assert.equal(
            (svg.match(/data-command-card=/g) || []).length,
            quotas[1],
          );
          assert.doesNotMatch(
            svg,
            /data-command-card="vote"/,
            "already voted for every option",
          );
          assert.match(
            svg,
            new RegExp(`data-stat="votesLeft" data-value="${quotas[0]}"`),
          );
          assert.match(
            svg,
            new RegExp(`data-stat="proposalsLeft" data-value="${quotas[1]}"`),
          );
          const proposal =
            activeRoundCount === 1
              ? /投票提案 内容/
              : /投票提案 地图 &lt;A&amp;B&gt; 内容/;
          if (quotas[1]) assert.match(svg, proposal);
          else assert.doesNotMatch(svg, /data-command-card="propose"|投票提案/);
        }
        const ended = buildVotePages({
          theme,
          result: { round: { ...current, status: "closed" }, activeRoundCount },
        }).pages[0];
        assert.doesNotMatch(ended, /data-command-card=/);
        const disabled = buildVotePages({
          theme,
          result: {
            round: {
              ...current,
              allowProposals: false,
              my: { ...current.my, votedOptions: ["a"] },
            },
            activeRoundCount,
          },
        }).pages[0];
        if (quotas[0])
          assert.match(
            disabled,
            activeRoundCount === 1
              ? /参与投票 2/
              : /投票 地图 &lt;A&amp;B&gt; 2/,
          );
        else assert.doesNotMatch(disabled, /data-command-card="vote"/);
        assert.doesNotMatch(disabled, /data-command-card="propose"/);
      }
});
