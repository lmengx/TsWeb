import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { buildVotePages, countdownState, voteDesigns } from "../render.js";

const now = Date.parse("2026-11-07T07:40:00Z");
const themes = {
  mist: "paper",
  space: "orbit",
  pixel: "grove",
  cream: "ticket",
};
function fixture(scenario = "list") {
  const options = [
    { id: "a", text: "保留现有世界", type: "preset", votes: 18, score: 27 },
    {
      id: "b",
      text: "周末开启新世界",
      type: "custom",
      proposerDisplay: "山岚",
      votes: 13,
      score: 20.5,
    },
    {
      id: "c",
      text: "主题建造周",
      type: "custom",
      proposer: "清风",
      votes: 7,
      score: 10.5,
    },
    {
      id: "d",
      text: "高难度周目",
      type: "custom",
      anonymous: true,
      proposerDisplay: "private-name",
      proposer: "private-account",
      proposerQq: "private-qq",
      votes: 4,
      score: 6,
    },
  ];
  const result = {
    viewer: { name: "星夜", bound: true },
    round: {
      title: "下期服务器玩法",
      status: "open",
      createdAt: "2026-11-06T12:00:00Z",
      endAt: "2026-11-09T12:00:00Z",
      maxVotesPerUser: 3,
      baseWeight: 1,
      allowUnbound: false,
      allowProposals: true,
      maxProposalsPerUser: 1,
      options,
      my: {
        votedOptions: scenario === "cast" ? ["a", "b"] : ["a"],
        votesLeft: scenario === "cast" ? 1 : 2,
        weight: 2.5,
        proposalsLeft: 1,
        myProposals: 0,
      },
    },
  };
  if (scenario === "cast") {
    result.weight = 2.5;
    result.castOption = { ...options[1], index: 2 };
  }
  if (scenario === "propose") {
    const option = {
      id: "e",
      text: "周末体验不同职业",
      type: "custom",
      proposerDisplay: "星夜",
      votes: 0,
      score: 0,
    };
    options.push(option);
    result.option = option;
    result.existing = false;
    result.round.my.proposalsLeft = 0;
    result.round.my.myProposals = 1;
  }
  if (scenario === "existing") {
    result.option = options[1];
    result.existing = true;
  }
  return result;
}

test("approved layouts preserve public names, option-local feedback, checkmarks, colors and calendar tiles", async () => {
  for (const [theme, design] of Object.entries(themes))
    for (const scenario of ["list", "cast", "propose", "existing"]) {
      const result = fixture(scenario);
      const { pages } = buildVotePages({
        result,
        theme,
        action: scenario === "existing" ? "propose" : scenario,
        now,
      });
      assert.equal(pages.length, 1);
      const svg = pages[0],
        palette = voteDesigns[design];
      assert.match(svg, new RegExp(`data-design="${design}"`));
      assert.match(svg, /提案人：山岚/);
      assert.match(svg, /提案人：清风/);
      assert.match(svg, /匿名提案/);
      assert.doesNotMatch(svg, /private-name|private-account|private-qq/);
      assert.doesNotMatch(
        svg,
        /官方选项|未自动投票|新增\s*1\s*个选项|新增一个选项|本次新增|此前已投|本次提案|本次投给|提案已提交|仅样式预览/,
      );
      assert.doesNotMatch(
        svg,
        /<rect[^>]*width="[1-8]"[^>]*height="(?:[3-9]\d|\d{3,})"/,
      );
      assert.equal(
        (svg.match(/data-option-index=/g) || []).length,
        result.round.options.length,
      );
      assert.equal(
        (svg.match(/data-voted="true"/g) || []).length,
        result.round.my.votedOptions.length,
      );
      assert.equal(
        (svg.match(/data-vote-check="true"/g) || []).length,
        result.round.my.votedOptions.length,
      );
      assert.match(svg, new RegExp(`fill="${palette.opBg}"`));
      assert.notEqual(palette.theme, palette.op);
      {
        assert.match(svg, /data-time-unit="days" data-time-value="02"/);
        assert.match(svg, /data-time-unit="hours" data-time-value="04"/);
        assert.match(svg, /data-time-unit="minutes" data-time-value="20"/);
        assert.match(svg, /截止 2026-11-09 20:00（北京时间）/);
      }
      if (scenario === "cast") {
        assert.equal((svg.match(/\+2.5 分/g) || []).length, 1);
        assert.ok(
          svg.indexOf("+2.5 分") > svg.indexOf('data-option-index="2"'),
        );
      }
      if (["propose", "existing"].includes(scenario)) {
        const label = scenario === "propose" ? "提案已加入" : "提案已存在",
          index = scenario === "propose" ? 5 : 2;
        assert.equal(svg.split(label).length - 1, 1);
        assert.ok(
          svg.indexOf(label) > svg.indexOf(`data-option-index="${index}"`),
        );
        assert.match(
          svg,
          new RegExp(
            `data-option-index="${index}" data-current="true" data-voted="false"`,
          ),
        );
      }
      const image = await sharp(Buffer.from(svg)).png().toBuffer(),
        metadata = await sharp(image).metadata();
      assert.equal(metadata.width, 960);
      assert.ok(metadata.height <= 3600);
    }
});

test("countdown uses the render clock, Beijing deadlines, zero clamp and unbounded-round states", () => {
  const round = fixture().round;
  assert.deepEqual(countdownState(round, now).values, ["02", "04", "20"]);
  assert.deepEqual(countdownState(round, now + 60000).values, [
    "02",
    "04",
    "19",
  ]);
  assert.deepEqual(countdownState(round, Date.parse(round.endAt)).values, [
    "00",
    "00",
    "00",
  ]);
  assert.equal(
    countdownState(round, Date.parse(round.endAt) + 1000).label,
    "已结束",
  );
  assert.equal(
    countdownState({ ...round, endAt: null }, now).label,
    "长期有效",
  );
  assert.deepEqual(countdownState({ ...round, endAt: null }, now).values, [
    "—",
    "—",
    "—",
  ]);
  assert.equal(
    countdownState({ ...round, endAt: null, archived: true }, now).status,
    "已归档",
  );
  assert.deepEqual(countdownState({ ...round, archived: true }, now).values, [
    "00",
    "00",
    "00",
  ]);
  assert.deepEqual(countdownState({ ...round, status: "closed" }, now).values, [
    "00",
    "00",
    "00",
  ]);
  assert.deepEqual(
    countdownState({ ...round, endAt: new Date(now + 5000).toISOString() }, now)
      .values,
    ["00", "00", "01"],
  );
  assert.match(
    countdownState({ ...round, endAt: "2026-11-08T16:00:00Z" }, now).caption,
    /2026-11-09 00:00/,
  );
  assert.equal(
    countdownState({ ...round, endAt: "invalid" }, now).label,
    "时间待确认",
  );
  for (const theme of Object.keys(themes)) {
    const { pages } = buildVotePages({
      result: fixture(),
      theme,
      now: Date.parse(round.endAt),
    });
    assert.match(pages[0], /已结束/);
    assert.doesNotMatch(pages[0], /参与投票 \d|提交提案：/);
  }
});

test("no invented personal state or identity, and missing option IDs never produce action feedback", () => {
  for (const theme of Object.keys(themes)) {
    const result = fixture("propose");
    delete result.round.my;
    delete result.viewer;
    delete result.option.id;
    result.round.options = result.round.options.map(
      ({ id, ...option }) => option,
    );
    result.round.options.push({
      text: "遗留提案",
      type: "custom",
      votes: 0,
      score: 0,
    });
    const svg = buildVotePages({
      theme,
      result,
      action: "propose",
      now,
    }).pages.join("");
    assert.doesNotMatch(
      svg,
      /data-stat=|data-voted="true"|data-current="true"|当前玩家|星夜 · 已绑定|提案已加入/,
    );
    assert.match(svg, /提案人：未记录/);
  }
});

test("theme overrides preserve an independent operation color and HTML-sensitive author names are escaped", () => {
  for (const [theme, design] of Object.entries(themes)) {
    const result = fixture();
    result.round.options[1].proposerDisplay = '山岚 <&"测试>';
    const svg = buildVotePages({ theme, accent: "#123456", result, now })
      .pages[0];
    assert.match(svg, /#123456/);
    assert.ok(svg.includes(voteDesigns[design].op));
    assert.match(svg, /提案人：山岚 &lt;&amp;&quot;测试&gt;/);
  }
});

test("all themes show public proposer names and QQ fallbacks before and after voting ends", () => {
  for (const theme of Object.keys(themes))
    for (const status of ["open", "closed"]) {
      const result = fixture();
      result.round.status = status;
      result.round.options = [
        {
          id: "a",
          text: "已绑定提案",
          type: "custom",
          proposerDisplay: "山岚",
          votes: 3,
          score: 3,
        },
        {
          id: "b",
          text: "未绑定提案",
          type: "custom",
          proposerDisplay: "qq:123456",
          proposerQq: "123456",
          votes: 2,
          score: 2,
        },
        {
          id: "c",
          text: "旧版提案",
          type: "custom",
          proposer: "qq:654321",
          votes: 1,
          score: 1,
        },
        {
          id: "d",
          text: "仅QQ提案",
          type: "custom",
          proposerQq: "112233",
          votes: 0,
          score: 0,
        },
        {
          id: "e",
          text: "匿名内容",
          type: "custom",
          anonymous: true,
          proposerDisplay: "private-player",
          proposer: "private-account",
          proposerQq: "998877",
          votes: 0,
          score: 0,
        },
        { id: "f", text: "无记录提案", type: "custom", votes: 0, score: 0 },
        { id: "g", text: "预设选项", type: "preset", votes: 0, score: 0 },
      ];
      const svg = buildVotePages({ theme, result, now }).pages.join("");
      for (const label of [
        "提案人：山岚",
        "提案人：QQ 123456",
        "提案人：QQ 654321",
        "提案人：QQ 112233",
        "提案人：未记录",
        "匿名提案",
      ]) {
        assert.match(svg, new RegExp(label));
      }
      assert.equal((svg.match(/提案人：/g) || []).length, 5);
      assert.doesNotMatch(svg, /private-player|private-account|998877|qq:/);
      if (status === "open")
        assert.doesNotMatch(
          svg,
          /data-leading="true"|data-leader-badge="true"/,
        );
      else assert.match(svg, /data-leader-badge="true"/);
    }
});
