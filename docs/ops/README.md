# TSWeb Cordis + Vue 运维速查

适用于使用 Cordis、Vue 3 和 TsWebHost 的 TSWeb 面板。若你负责排障，请先核对实际安装版本，再参考下表。本文的源码路径以 Cordis 工程为根目录。旧版 main 快照没有这些目录。

**快速入口**　[故障排查](#3-常见现象) · [现场摘要模板](#4-可复制的现场摘要) · [组件版本快照](components.md) · [仓库导航](../../AGENTS.md)

## 在没有本机源码的情况下查阅 Cordis

源码已公开在 [migration/cordis-vue 分支](https://github.com/lmengx/TsWeb/tree/migration/cordis-vue)。下面的链接固定到本次迁移快照 `24098fc`，可单独分享给排障人员或 AI 助手。该快照包含开发中的改动，使用前先核对现场版本。

| 排查目标 | 可直接查阅的源码与说明 |
| --- | --- |
| 如何从界面追踪请求 | [三端架构](https://github.com/lmengx/TsWeb/blob/24098fce132159d74608bf54b70291c2a04793c4/docs/architecture/overview.md) · [组件版本差异](https://github.com/lmengx/TsWeb/blob/24098fce132159d74608bf54b70291c2a04793c4/docs/migration.md) |
| 确认实际目录、启动方式 | [面板启动入口](https://github.com/lmengx/TsWeb/blob/24098fce132159d74608bf54b70291c2a04793c4/src/index.js) · [TShock 安装器](https://github.com/lmengx/TsWeb/blob/24098fce132159d74608bf54b70291c2a04793c4/plugins/tsweb-installer/README.md) |
| 插件未出现、更新或下发异常 | [插件目录](https://github.com/lmengx/TsWeb/tree/24098fce132159d74608bf54b70291c2a04793c4/plugins) · [市场服务](https://github.com/lmengx/TsWeb/blob/24098fce132159d74608bf54b70291c2a04793c4/plugins/market/index.js) · [逐服同步](https://github.com/lmengx/TsWeb/blob/24098fce132159d74608bf54b70291c2a04793c4/src/plugin-sync.js) |
| 备份、角色或跨服交接异常 | [开档与备份](https://github.com/lmengx/TsWeb/blob/24098fce132159d74608bf54b70291c2a04793c4/plugins/automation/README.md) · [维度 1.x](https://github.com/lmengx/TsWeb/blob/24098fce132159d74608bf54b70291c2a04793c4/plugins/dimensions/README.md) · [维度 2.x](https://github.com/lmengx/TsWeb/blob/24098fce132159d74608bf54b70291c2a04793c4/dimensions-v2/README.md) |

## 交接给运维人员或 AI 助手

先判断用户使用旧版 TSWeb 还是 Cordis 版，确认目标服与本次操作范围。先做只读检查。回答时分开列出现场已确认的信息、发行资料、开发版推断和仍缺的证据。无法确认当前版本时，说明差异可能影响哪一步。不要根据市场最新版猜测已安装版本。修改前说明影响范围、备份位置、验证和恢复步骤，取得相应授权。不要索取密码、令牌、Cookie、完整配置、原始玩家数据或未脱敏日志。

## 1. 认清架构

| 辨认位置 | 旧版 | Cordis + Vue 版 |
| --- | --- | --- |
| 源码布局 | `backend/`、`frontend/`、`plugin/Main.cs` | `src/index.js`、`client/`、`plugins/<插件名>/` |
| 游戏服 | 以 `TSWeb.dll` 为主 | `TsWebHost.dll` 接收端和独立业务 DLL |
| 操作入口 | [旧版源码快照](https://github.com/lmengx/TsWeb/tree/636fae40c39d86a103853cf5215937c72226c8ef) | 管理面板的服务器管理、已安装插件、插件市场 |

发行包可能没有 Vue 或 C# 源码。现场优先看接收端、面板插件清单及启动方式。安装器托管、独立面板和源码进程的工作目录、重启方式可能不同。源码示例中的 3000 端口、数据目录及路径都不能直接套用。

## 2. 先确定现场版本

1. 记录面板运行方式、系统、问题发生时间与时区，给目标服务器取匿名代号。确认当前账号能查看哪些服务器。共用宿主上的全局启停和分服生效范围会产生不同影响。
2. 独立 Windows 包如有 `release.json`，提取 `releaseId`、`version`、`source.revision`、`source.dirty`、`source.sha256` 及 `receiver.sha256`。这是出包时的信息。`dirty=true` 表示提交号不能完整描述该构建。单独更新后还要查看实时清单。
3. 从「已安装插件」记录相关组件版本、启用意图、后端是否就绪、该服是否在生效范围及同步状态。Web 前端可以单独投放，另记实际前端版本。若有合法访问权限，开发版提供只读的 `GET /api/plugins` 和 `GET /api/market/installed`。不同版本和权限可能返回不同字段，后者还依赖市场插件。只摘录排障需要的字段。
4. 在市场汇总中区分 `version`（登记版本）、`currentVersion`（考虑独立投放后的版本）、`marketVersion`（可更新版本）。若存在 `hostUi.version`，一并记录。CDN 发布不代表现场已更新。
5. 含 DLL 的插件按目标服务器核对目标、落盘 `installedHash` 和运行 `runningHash`。插件压缩包的 SHA-256、接收端文件 SHA-256 和业务 DLL 组合哈希各有用途，不能直接互比。

## 3. 常见现象

| 现象 | 优先检查 | 对应开发源码 |
| --- | --- | --- |
| 接服后长时间等待 | TShock 初始化状态、接收端版本、当前 REST 连接和 SSE 回执，确认问题属于哪一台服 | `plugins/init/`、`plugins/tsweb-host/`、`src/push.js` |
| 插件已启用，但没有菜单 | 后端是否就绪、依赖、当前账号及服务器权限、是否提供前端入口、侧边栏设置 | `src/loader.js`、`client/core/plugin-manager.js` |
| 插件已安装，服内功能未生效 | 全局启停、目标服生效范围、是否有 DLL、会话及落盘和运行哈希 | `src/plugin-sync.js`、`client/views/Plugins.vue` |
| 市场页面或 Web UI 与说明不同 | 比较实际前端投放、后端登记与市场发行版本，确认有无离线索引或镜像覆盖 | `plugins/market/index.js`、`plugins/web/` |
| 维度、开档或存档异常 | 先区分 `dimensions` 和 `dimensions-v2`，确认世界归属、共享与本地角色、最近备份及任务状态，保留现场 | `plugins/dimensions/`、`dimensions-v2/`、`plugins/automation/` |

当前开发版中，`waiting` 通常表示还在等连接，`checking` 表示正在核对清单，`staged` 可表示已落盘且等待世界就绪，`synced` 表示目标与落盘、运行哈希吻合。遇到 `blocked` 或 `retry` 时先取该服的具体错误。没有游戏服 DLL 的插件无需这组状态。

## 4. 可复制的现场摘要

```text
架构与安装方式 =
系统、TShock 版本、目标服代号 =
发生时间、时区、症状与最近改动 =
面板 releaseId / revision / dirty（若有） =
Web 后端登记版本 / 前端投放版本 =
接收端版本 / 连接状态 =
问题插件名 / 已装版本 / 市场版本 =
全局启用 / 后端就绪 / 该服生效 =
DLL 同步阶段 / 目标、落盘、运行哈希是否吻合 =
脱敏错误摘要 =
允许操作范围 / 可用备份 =
```

## 5. 发行信息的边界

[Cloudflare 市场索引](https://cdn.plugin.tlry.me/market.json) 是所查开发版默认的在线来源，2027-01-01 12:28 UTC 的快照有 48 项。[GitHub 发行索引快照](https://github.com/lmengx/tsweb-plugins/blob/aa5b5cbd8b57a36333bddac3be083eba8a01e136/market.json) 有 37 项。两份索引都无法证明某台面板实际安装了什么。索引无法打开时可以查看[发行快照](components.md)。正式排障以目标面板为准。

## 6. 变更与恢复

- 改动前记录故障现场和影响范围，确认最近一次可用备份。全局更新、停用或卸载可能影响多个服。需要单服处理时先确认该插件支持分服操作。
- 先在隔离环境验证。对运行数据、面板配置、世界和角色存档分别核对恢复点。不要把带有账户、服务器登记或玩家数据的备份上传到公开仓库。
- 每次只改一个可验证的因素。检查面板登录、目标服连接、目标插件和另一台未选中服务器的状态。若验证失败，停止后续批次，按事先确认的恢复方案处理，保留脱敏错误摘要。
- 不确定某个历史包对应哪份源码时，标注“发行包已知，源码未核实”。不要用开发分支的实现推断目标服务器已经启用该行为。
