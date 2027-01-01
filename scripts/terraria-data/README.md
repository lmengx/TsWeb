# Terraria 共享资源与弹幕来源

物品库 data-items 和弹幕库 data-projectiles 从 1.1.0 开始使用相同的资源版本。游戏版本单独记录在各自的 client/catalog.json 中。反作弊只引用 TSWeb 本地资源，运行时不依赖游戏 DLL、构建工具或外网。

## 访问约定

| 用途 | TSWeb 静态路径 |
| --- | --- |
| 物品字典 | /plugins/data-items/client/ID.json |
| 物品图标 | /plugins/data-items/client/img/img/Item_1226.png |
| 弹幕字典 | /plugins/data-projectiles/client/ProjectileData.json |
| 弹幕图标 | /plugins/data-projectiles/client/img/proj/proj_1128.png |
| 来源索引 | /plugins/data-projectiles/client/ProjectileSources.json |
| 版本和摘要 | 两库各自的 client/catalog.json |

来源索引的键是弹幕 ID。byProjectile 给出可能关联的装备、弹药或机关物品 ID，compatible 单列能发射通用弹药的武器，roles 按物品区分类型，origins 按弹幕标记环境、敌方或未实装等信息。缺项表示尚无记录。服务端可调用以下方法。

```js
await ctx.itemData.catalog()
await ctx.projectileData.catalog()
await ctx.projectileData.sourcesOf(85)
await ctx.projectileData.projectilesOf(1226)
await ctx.projectileData.projectilesOf(533, { includeCompatible: true })
```

来源关系用于展示和检索。同一弹幕可能来自多个物品，部分效果还需要套装或其他条件。反作弊方案单独指定哪些弹幕沿用哪件物品的处罚，资源升级不会新增封禁规则。

## 维护和本地测试

在 cordis-vue 下执行。生成器使用 .NET 9、本机 OTAPI.dll 和 ModFramework.dll。可用环境变量 GameApiDir 指定 DLL 目录。TSWEB_MARKET_DIR 可指定存放旧版市场索引和归档的路径。

1. 游戏升级后同步更新两个字典与图标。复核 Program.cs 导出的 Item 和 PickAmmo 数据、Player.ItemCheck_Shoot 转化、effects.mjs 中的衍生攻击与装备效果，再更新 build.mjs 的游戏版本和发行号校验。两库同时提升 package.json 版本并更新发布说明。
2. 执行以下命令生成、校验、构建和实装。release.mjs 默认只在 tmp 下准备两份发行包和合并索引。local.mjs 会把旧市场的两个已发布包解入新的 tmp/tsweb-catalog-*，加载真实 TSWeb 服务与反作弊插件，调用市场同步两次，并验证 HTTP 和服务接口。加 --serve 可在 127.0.0.1:4193 检查页面。方案编辑只写浏览器副本。

```powershell
node scripts/terraria-data/build.mjs
node scripts/terraria-data/build.mjs --check
node scripts/build-client.mjs market anti-cheat
node scripts/build-anti-cheat-plans.mjs --projectiles --shared
node scripts/terraria-data/release.mjs
node scripts/terraria-data/local.mjs --serve
```

当前 1.4.5.8 的 3705、3706 是没有贴图的占位物品。弹幕 1130 的游戏资源是透明占位，图标使用同一悠悠球的 555。1128 取原贴图第一帧。图标沿用本地游戏资源，生成器在资源缺失或字典不一致时停止。

## 正式发布与同步

首次部署还需走常规市场流程发布 market 2.4.4 和 anti-cheat 2.4.4。资源发布器只处理两个数据包。明确发布时使用 node scripts/terraria-data/release.mjs --upload，本地 Wrangler 登录后才可执行。它读取 R2 当前索引，合并两个条目，先在隔离宿主验证，再上传包并回读校验，最后检查原索引是否变化并上传新索引。避免与其他发布同时操作。保留同版本不可变约束，并归档发布后的索引和包供下一次本地升级测试。

新版市场对官方源默认启动一分钟后检查，之后每六小时检查一次。可在 data/market/config.json 中设置 catalogSync 为 false 后重启关闭。离线目录和自定义镜像不启动定时任务，测试脚本显式调用同步方法。只有两个已启用的内置库同时具备一致的目标版本才能更新。队列繁忙或有预约时跳过。更新会校验包、服务代码、静态文件范围、图标摘要和字典关联。若服务代码变化，须在审查后同步修改 market/catalog-sync.js 的服务摘要并发布市场更新。

两个包先一起校验，随后逐包热更新。单包失败由原市场机制回滚该包，下一轮补齐未完成的更新。前端在旧库或版本混用时仍显示弹幕名称与 ID。已经打开的页面刷新后使用新版资源。
