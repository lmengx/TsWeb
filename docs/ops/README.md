# TSWeb Cordis + Vue 运维速查

本手册适用于使用 Cordis、Vue 3 和 TsWebHost 的面板。先核对实际安装版本，再用下表查阅对应代码。旧版用户可到 [legacy/monolith](https://github.com/lmengx/TsWeb/tree/legacy/monolith) 查阅原有实现。

**快速入口**　[常见现象](#3-常见现象) · [现场摘要模板](#4-可复制的现场摘要) · [发行包排障](#用发行包排查插件问题) · [组件版本快照](components.md) · [仓库导航](../../AGENTS.md)

## 在没有本机源码的情况下查阅 Cordis

[主仓库](https://github.com/lmengx/TsWeb)的 `main` 分支已包含 Cordis 源码。下表链接跟随当前文档所在的分支或提交。需要复查迁移时的实现，可查看[固定源码快照 24098fc](https://github.com/lmengx/TsWeb/tree/24098fce132159d74608bf54b70291c2a04793c4)。核对现场版本时，请优先采用与该版本对应的提交和发行记录。

| 排查目标 | 可直接查阅的源码与说明 |
| --- | --- |
| 如何从界面追踪请求 | [三端架构](../architecture/overview.md) · [组件版本差异](../migration.md) |
| 确认实际目录、启动方式 | [面板启动入口](../../src/index.js) · [TShock 安装器](../../plugins/tsweb-installer/README.md) |
| 插件未出现、更新或下发异常 | [插件目录](../../plugins/) · [市场服务](../../plugins/market/index.js) · [逐服同步](../../src/plugin-sync.js) |
| 备份、角色或跨服交接异常 | [开档与备份](../../plugins/automation/README.md) · [维度 1.x](../../plugins/dimensions/README.md) · [维度 2.x](../../dimensions-v2/README.md) |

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
4. 在[市场汇总](../../plugins/market/index.js)的 `items[]` 中区分 `version`（登记版本）、`currentVersion`（用于比较更新的版本）和 `marketVersion`（索引版本）。看 `hasUpdate` 判断是否有更新。Web 独立投放只替换 `web/public/`，另记响应顶层的 `hostUi.version`。投放版本不低于登记版本时，市场用投放版本比较更新。条目内的 `hostUi` 只是布尔标志。
5. 通过接收端同步业务 DLL 时，按目标服查看本次连接的清单或回执。在 `sync[目标服 ID]` 中核对目标 `desiredHash`、落盘 `installedHash` 和运行 `runningHash`。三者采用同一套 [DLL 组合哈希算法](../../src/plugin-sync.js)。即使只有一个 DLL，也不能直接拿单文件、接收端或 TGZ 的 SHA-256 与之比较。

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
市场来源 / 对照的 TGZ 版本与 SHA-256 / 是否与现场原包匹配 =
全局启用 / 后端就绪 / 该服生效 =
DLL 同步阶段 / 目标、落盘、运行哈希是否吻合 =
同一时段的面板错误 / 接收端回执 / 游戏服日志摘要（脱敏） =
已确认的事实 / 仍需验证的推断 =
允许操作范围 / 可用备份 =
```

## 5. 发行信息的边界

[Cloudflare 市场索引](https://cdn.plugin.tlry.me/market.json) 是所查开发版默认的在线来源，2027-01-01 12:28 UTC 的快照有 48 项。[GitHub 发行索引快照](https://github.com/lmengx/tsweb-plugins/blob/aa5b5cbd8b57a36333bddac3be083eba8a01e136/market.json) 有 37 项。两份索引都无法证明某台面板实际安装了什么。索引无法打开时可以查看[发行快照](components.md)。正式排障以目标面板为准。

### 用发行包排查插件问题

没有本机源码时，能联网并使用终端的 Codex 可以直接读取公开索引和发行包。先按[第 2 节](#2-先确定现场版本)确定要查的组件和版本。以下操作都在独立分析环境完成，无需在生产服安装工具或加载插件。

**1. 找到对应版本的原包**

- 先确认[市场服务](../../plugins/market/index.js)使用的来源。`localDir` 非空时优先读取离线目录，否则使用 `mirrorOverride` 指定的基址或[默认在线索引](https://cdn.plugin.tlry.me/market.json)。索引中的 `repo`、`branch` 不能证明实际下载来源。
- 在 `market.json` 的 `packages[]` 中按 `name` 和 `version` 精确匹配。以索引所在目录为基址解析条目的 `url`，记录 `size`（字节）、`sha256` 和索引时间 `updated`。若现场版已下架或索引只列新版，查历史索引、可信存档或经授权取得的现场原包。
- 同版本可能重新发包。若能读取安装时的[登记记录](../../src/registry.js)，用 `packageHash` 核对当时的 TGZ，Web 独立投放另核对 `hostUi.sha256`。只读接口未必返回这些字段。无匹配原包时，可只读比对现场文件，注明哪些结论仅来自相近版本。

**2. 校验并检查 TGZ**

把下载的包保存为临时目录里的 `plugin.tgz`。核对字节数，用 PowerShell 的 `Get-FileHash ./plugin.tgz -Algorithm SHA256` 或 Linux 的 `sha256sum plugin.tgz` 对照可信索引。大小或摘要不符时停止解包，重新确认来源。校验通过只能说明包与该索引一致。

先用 `tar -tvzf plugin.tgz` 查看清单。确认文件都在预期插件目录内，没有绝对路径、上级目录跳转、链接或特殊文件，再解到空目录。只做静态检查，不执行包内脚本或加载 DLL。

| 要查的问题 | 解包后从哪里看 |
| --- | --- |
| 插件身份与依赖 | 核对 `<插件名>/package.json` 的 `name`、`version`、`tsweb.requires`，与现场依赖及后端就绪状态对照 |
| 请求或菜单异常 | 从 `index.js` 跟到路由、权限和配置读取逻辑。按 `tsweb.client`、`tsweb.styles` 检查 `dist/`，宿主 Web 前端另查 `web/public/` |
| 服内命令或事件异常 | 按 `tsweb.dll` 查找 `plugin/*.dll`，核对出问题的游戏服实际收到和加载了什么 |

[打包规则](../../scripts/pack-plugin.mjs)会排除开发目录、测试和 C# 工程。缺少 Vue 或 C# 源文件本身不能说明运行功能缺失。

**3. 必要时反编译游戏服 DLL**

在分析机上查找 [ILSpy 命令行工具](https://www.nuget.org/packages/ilspycmd)。若未安装且有兼容的 .NET SDK，可在临时目录运行 `dotnet tool install ilspycmd --tool-path ./tools`，随后用 `./tools/ilspycmd` 代替下面的 `ilspycmd`。

以 `task-scheduler` 2.0.3 为例，在存放已校验的 `plugin.tgz` 的临时目录中只提取需要的文件。先根据清单确认路径，其他插件按实际文件名替换。

```sh
tar -xzf plugin.tgz task-scheduler/package.json task-scheduler/index.js task-scheduler/plugin/TaskScheduler.dll
ilspycmd task-scheduler/plugin/TaskScheduler.dll > TaskScheduler.cs
```

- 用日志里的错误文本、异常类型或堆栈方法名定位代码，检查触发条件、失败分支和重试行为。缺少依赖时可用 `-r` 指定匹配版本的程序集目录。仍有类型解析警告时，标注受影响的推断。反编译结果仅供分析。
- [维度 2.x](../../dimensions-v2/panel/deployment.js) 还需读取 `dimensions-v2/bundle.json`。对 `files["Dimensions.Core.dll"]` 和 `files["Dimensions.Loader.dll"]` 各自的 `content` 做 Base64 解码，核对解码后字节的 SHA-256 与同项 `sha256` 再分析。仅查看市场的 `dll` 列表会漏掉这两个文件。

**4. 用现场日志验证判断**

按目标服代号、插件名、时间与时区对齐面板和 TShock 日志。[安装器托管的面板](../../plugins/tsweb-installer/plugin/ManagedPanel.cs)查 `<面板根目录>/logs/panel-yyyyMMdd.log`，独立进程查控制台或服务日志。只摘录相关时段的脱敏信息。

- **安装成功但功能没生效时**，在面板查加载状态和同步阶段，在游戏服查[接收端日志](../../plugins/tsweb-host/PluginSync.cs)。出现“[TsWebHost] 插件已接收并校验”后，若落盘哈希匹配、运行哈希为空且报告 `waiting-for-world`，当前仍是 `staged`。继续查“业务插件已生效”或“暂存插件激活失败”，并复核本次连接的运行哈希。
- **定时任务报超时时**，在反编译结果中查找 [`MainThreadDispatcher.Post`](../../plugins/task-scheduler/plugin/TaskSchedulerDispatcher.cs)。主线程尚未就绪时命令没有入队。若报“等待游戏主线程执行超时”，命令已入队，仍可能稍后执行。先核对任务记录、游戏服日志和实际效果，避免重复发奖等操作。

若 GitHub 源码、发行包与现场行为有差异，以已核实的运行文件、有效配置和现场记录为准。说明查过哪个包、哪台服和哪个时间段，列出尚未证实的判断。确认原因后再按[变更与恢复](#6-变更与恢复)处理。

## 6. 变更与恢复

- 改动前记录故障现场和影响范围，确认最近一次可用备份。全局更新、停用或卸载可能影响多个服。需要单服处理时先确认该插件支持分服操作。
- 先在隔离环境验证。对运行数据、面板配置、世界和角色存档分别核对恢复点。不要把带有账户、服务器登记或玩家数据的备份上传到公开仓库。
- 每次只改一个可验证的因素。检查面板登录、目标服连接、目标插件和另一台未选中服务器的状态。若验证失败，停止后续批次，按事先确认的恢复方案处理，保留脱敏错误摘要。
- 不确定某个历史包对应哪份源码时，标注“发行包已知，源码未核实”。不要用开发分支的实现推断目标服务器已经启用该行为。
