# 在线统计 0.4.0

游戏服的 `OnlineStats.dll` 与面板的 `online-stats` 配套使用。总览由 Web 提供，玩家详情由 Base 提供。

## 统计口径

- 游戏主线程首次更新即采样，随后按单调时钟每 10 秒采样一次。人数按 TShock 的 `Active && FinishedHandshake` 判定。空服暂停时由空服回调共用同一个采样计时器，空服回调不计入在线时长。主线程停顿期间不虚构样本。
- 每小时以游戏服本地时间分组。首次采样、峰值上升、跨小时和正常卸载时写库，其他变化每分钟合并写入。写入失败时保留内存记录重试。重载时读回本小时峰值。
- 累计时长仍按每 3600 Tick 为活跃且已登录的玩家增加 1 分钟。只读排行榜、日历与累计时长接口继续访问 `player_daily_stat`。小时采样不更新该表。
- 总览取当小时采样峰值和本页面观测到的实时在线数的较大值。仅页面观测到的瞬时峰值不会回写游戏服。无采样时曲线留空，采到空服时显示 0。

## 兼容性

升级自动创建 `hourly_online_stats`，分别存储峰值、最新和登录活动三个 JSON 名单。旧表 `hourly_online_snapshot` 原样保留，同一小时已有新记录时优先读新记录。升级当小时以旧名单作为起点。旧版已覆盖的峰值及空格分隔导致的姓名歧义无法还原。

单服 `/api/online-stats/hourly` 返回 `server_hour_ts`（游戏服 YYYYMMDDHH）。每条记录的 `online_players` 和 `count` 对应采样峰值，`latest_players` 和 `latest_count` 对应最近一次采样，`activity_players` 为该小时采到的登录玩家并集，供玩家详情判断是否曾在线。旧数据标为 `legacy`，旧 DLL 没有服端时钟时使用浏览器时钟。多服查询延续按名称取并集的约定，各服峰值可能发生在不同时刻，合并结果不能视为同时在线峰值。

## 本地回归

在工作树根目录执行以下命令。C# 测试使用模拟游戏钩子与内存 SQLite，直接编译生产统计代码。

```powershell
dotnet run --project plugins/online-stats/test
node --test client/test/online-stats.test.mjs client/test/hourly-curve.test.mjs client/test/views.test.mjs
```

## 维度中心账号兼容

接入维度 1.2.0 前请同步更新本插件游戏服 DLL；本服历史数字 ID 保留。中心账号与共享角色的写操作应在维度中心执行，迁移接入说明见维度包内 MIGRATION.md。
