# TSWeb Cordis 开发与排障约定

`main` 维护 Cordis + Vue 3 源码。使用 `TSWeb.dll` 和 `plugin/Main.cs` 的旧版请查阅 [legacy/monolith](https://github.com/lmengx/TsWeb/tree/legacy/monolith)。开发环境准备见 [README](README.md)。

## 远程排障

没有本机源码时，Codex 可按[运维指南中的发行包排障流程](docs/ops/README.md#用发行包排查插件问题)从公开资料开始。先做只读检查，只收集必要的脱敏信息。

1. 按[现场摘要模板](docs/ops/README.md#4-可复制的现场摘要)确认目标服、故障时间与症状。分别核对宿主、Web 后端与独立投放的前端、接收端、插件版本及该服实际加载状态。
2. 确认现场市场来源，默认查[在线索引](https://cdn.plugin.tlry.me/market.json)。按插件名和现场版本取对应 TGZ。同版可能重发，找不到匹配包时查[发行快照](docs/ops/components.md)和可信存档，不能用最新版代替。
3. 核对包大小和 SHA-256，在独立临时目录解包，检查清单、依赖、后端 JS 和前端产物。静态排查时不安装插件、不执行包内代码。
4. 涉及游戏服逻辑时，查对应的业务 DLL。按需在分析环境查找或安装 `ilspycmd` 等工具反编译，对照异常、方法与调用条件。维度 2.x 另查 `bundle.json`。
5. 用[迁移对照](docs/migration.md)定位代码，优先引用与现场版本对应的提交。源码、市场包和现场不一致时，以已核实的运行文件与状态为准。明确区分已验证的行为、基于主线或反编译的推断及缺失的证据。
6. 对齐同一服、同一时段的面板日志、接收端回执和游戏服日志，验证故障原因。修复前确认授权、影响范围和回退方案，修复后复查原症状与实际生效状态。

## 定位改动

- 面板启动和目录解析从 [src/index.js](src/index.js) 开始。插件加载、登记和同步分别由 [loader.js](src/loader.js)、[registry.js](src/registry.js)、[plugin-sync.js](src/plugin-sync.js) 负责。
- 客户端从 [client/main.js](client/main.js) 和 [client/host.js](client/host.js) 开始。内置页面放在 `client/views/`。业务页面按名称查找 `plugins/<name>/ui/index.js`。
- [维度 1.x](plugins/dimensions/) 与 [维度 2.x](dimensions-v2/) 分开维护。2.x 的面板代码位于 [dimensions-v2/panel/](dimensions-v2/panel/)，单独运行 `node dimensions-v2/build-panel.mjs` 构建界面。
- 检查插件时联读 `package.json`、`index.js`、权限声明及对应测试。涉及游戏服时继续检查该插件的 C# 工程和 `plugins/tsweb-host/`。具体链路见[架构说明](docs/architecture/overview.md)。
- 先确认当前分支和已有工作区修改。保留与任务无关的改动。只编辑源文件，客户端编译输出由构建脚本生成。

## 插件与权限

1. 插件目录名与包名保持一致。按 `src/plugin-contract.js` 校验清单。当前协议要求 `tsweb.accessApi=1`，提供客户端时要求 `tsweb.clientApi=2`，显式声明接收端协议时使用 `tsweb.receiverProtocol=2`。
2. 在后端声明权限、操作与 API 的对应关系，通过 `ctx.auth.access.policyApp` 执行路由授权。页面和扩展声明所需的 `feature`。新增页面同时验证获授权账号、无权限账号和授权撤销后的行为。
3. 服务器业务页只操作宿主选中的服务器。服务端核验目标和权限，拒绝缺少或冲突的目标。禁止回退到第一台服务器。跨服汇总放到后端管理页，对每个目标逐一授权，任务执行时重新核对。
4. 请求、草稿、缓存、重试和定时保存都按服隔离。切服时取消旧请求或丢弃迟到结果。测试时覆盖同时有两服权限、只有单服权限以及原服离线时切服的情形。
5. 组件通过 `@tsweb/client` 访问宿主和共享 SDK。注册页面、导航与扩展时使用宿主提供的接口，避免操作其他插件的 DOM。在卸载时释放订阅、监听器和定时器。优先使用局部样式。
6. 后端通过 Cordis 服务协作。持久状态写入 `ctx.paths.dataOf(name)` 返回的目录，避免放进插件安装目录。区分启用意图、后端就绪和目标服 DLL 生效状态。

## 检查与交付

- 在独立检出中用 `npm ci` 安装锁定依赖。前端改动运行 `npm run build:client` 和 `npm run test:client`。权限改动运行 `npm run check:access`。跨层改动运行 `npm run test:architecture`，再补受影响插件的专用测试。
- C# 构建显式传入匹配测试服的 `TsWebApiDir`，保持 `shared/` 引用可解析。验证跨端部署时检查接收端回执及目标、落盘、运行哈希。
- 仅使用独立测试数据。避免在指向源码的插件目录内执行市场安装、更新、卸载。现场只读核查与实际变更分开。涉及发布、部署、回档或重启时，先核对授权范围、目标和回退方案。
- 提交前审查暂存差异和新增文件。禁止携带真实凭据、账号或玩家数据、服务器清单、原始日志、备份、开发机专有路径和未审核的二进制产物。示例与测试使用合成数据。
- 交付时记录改动范围、运行过的检查和未验证项。源码版本、独立前端投放、市场发行和现场运行情况分别说明。未取得对应版本证据时，明确标注推断的范围。
