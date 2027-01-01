# TSWeb · Cordis + Vue 3

TSWeb 是面向 Terraria 服主的 TShock 多服务器管理面板。你可以在浏览器里切换服务器、查看在线情况、管理玩家和权限、发送控制台命令。备份、地图历史和反作弊等功能由插件提供，能否使用取决于当前安装的插件、目标服务器和账号授权。

**`main` 是 Cordis + Vue 3 的开发主线。** 游戏服加载 `TsWebHost.dll` 时，请从本页开始。使用 `TSWeb.dll` 和 `plugin/Main.cs` 的旧版请查阅 [legacy/monolith](https://github.com/lmengx/TsWeb/tree/legacy/monolith)。

**排查已部署的面板时**，先按[运维指南](docs/ops/README.md)核对面板、接收端、已投放的 Web 前端和插件版本。主线可能包含尚未发行的改动。向维护者或 AI 助手求助时，可附上[脱敏现场摘要](docs/ops/README.md#4-可复制的现场摘要)。

## 从哪里开始

| 目标 | 入口 |
| --- | --- |
| 了解浏览器、面板和游戏服之间的关系 | [架构与请求路径](docs/architecture/overview.md) |
| 比较开发源码、发行包与已部署版本 | [迁移范围](docs/migration.md) · [发行快照](docs/ops/components.md) |
| 开发和测试插件 | [开发约定](AGENTS.md) · [Base 插件](plugins/base/) |
| 查找登录、切服和插件页面 | [Vue 入口](client/main.js) · [前端宿主](client/host.js) · [总览](client/views/Overview.vue) |
| 查找后端启动和插件生命周期 | [宿主入口](src/index.js) · [加载器](src/loader.js) · [插件登记](src/registry.js) |
| 追踪游戏服插件下发 | [同步逻辑](src/plugin-sync.js) · [TsWebHost 接收端](plugins/tsweb-host/) |
| 区分两代维度实现 | [维度 1.x](plugins/dimensions/README.md) · [维度 2.x](dimensions-v2/README.md) |

## 在独立环境启动开发面板

使用新的源码检出目录。建议使用 Node.js 24 和随附的 npm。根项目声明的最低 Node.js 版本为 20.9。安装时保留可选依赖，以便加载当前平台的 `sharp` 原生模块。在仓库根目录执行下列命令。

```sh
npm ci
npm run build:client
```

构建会将宿主页、共享 SDK 和浏览器运行时写到 `plugins/web/public/`，并将 `plugins/*/ui/index.js` 对应的插件界面编译到各自的 `dist/`。只构建单个插件时可执行 `node scripts/build-client.mjs base`。[维度 2.x 面板](dimensions-v2/panel/)位于独立目录，需另行执行 `node dimensions-v2/build-panel.mjs`。

以下示例使用 PowerShell。请先限制测试端口只能从本机访问，确认使用独立数据目录，避免接入生产服。宿主没有将监听地址限定在回环接口。

```powershell
$env:TSWEB_PLUGINS_DIR = Join-Path $PWD 'plugins'
$env:TSWEB_DATA_DIR = Join-Path $PWD 'data'
$env:TSWEB_INCOMING_DIR = Join-Path $PWD 'incoming'
$env:TSWEB_PORT = '3100'
npm start
```

核对控制台显示的三个目录，在浏览器访问 `http://localhost:3100/`。使用空数据目录时，按页面提示创建测试管理员。按 Ctrl+C 停止进程。未设置 `TSWEB_PORT` 时默认使用 3000。

**此示例直接加载源码目录中的插件。** 在这个实例里安装、更新或卸载插件可能改写源码。验证插件管理流程时，请使用单独的运行时插件副本和独立数据目录。

维度代理和 QQ 官方机器人需要各自的后端依赖与构建步骤。在根目录依次运行下列可选命令。维度引擎依赖还需要 Git 能够访问其锁定的上游版本。

```sh
npm ci --prefix plugins/dimensions
npm run build:engine --prefix plugins/dimensions
npm install --prefix plugins/qq-serve --no-package-lock
npm run build:backend --prefix plugins/qq-serve
```

## 连接 TShock 测试服

仅构建前端不会生成游戏服 DLL。要验证基础接入，准备 .NET 9 SDK，并将与测试服版本匹配的以下程序集放到仓库外的同一目录。

- `TShockAPI.dll`
- `OTAPI.dll`、`TerrariaServer.dll`、`HttpServer.dll`、`ModFramework.dll`

在同一个 PowerShell 会话中停止开发面板，然后执行下列命令。每次构建成功后再执行下一步。

```powershell
$api = (Resolve-Path -LiteralPath (Read-Host '输入 TShock 引用程序集目录')).Path
$env:TsWebApiDir = $api
dotnet build plugins/tsweb-host/TsWebHost.csproj -c Release "-p:TsWebApiDir=$api"
dotnet build plugins/base/plugin/Base.csproj -c Release "-p:TsWebApiDir=$api"
Copy-Item -LiteralPath 'plugins/base/plugin/bin/Release/net9.0/Base.dll' -Destination 'plugins/base/plugin/'
$env:TSWEB_HOST_DLL = (Resolve-Path 'plugins/tsweb-host/bin/Release/net9.0/TsWebHost.dll').Path
npm start
```

在测试服加载配套的 `TsWebHost.dll`，通过面板的「服务器管理」接入。确认 Base 在目标服已同步。其他含游戏服逻辑的插件还需要各自的 DLL。未接入测试服时，可以独立检查界面和面板逻辑。

## 验证和发行

浏览器测试使用根目录的 Playwright 开发依赖与本机浏览器，部分用例使用 Chrome。完整架构测试需要先构建前端、接收端和 Base，并按上面步骤复制 Base.dll。反作弊的 DLL 级用例还需要将本机编译的 AntiCheat.dll 放到对应插件目录。

两项旧版市场升级测试依赖 2026-10-31 r15 的 Cordis Windows Lite 发行目录。可将环境变量 `TSWEB_BASELINE_ROOT` 指向解压后的 `tsweb-0.1.1-win-lite-x64`。直接使用当前源码作为旧版基线会改变权限模型与升级断言。该发行目录不随源码提交。

```sh
npm run check:access
npm run test:architecture
```

架构测试包含权限检查、客户端和部分基础插件测试。改动其他插件时还需运行对应测试。记录实际检查范围，区分本机测试、测试服联调和正式投放。

Windows 基础包仅包含账户、Base、物品和弹幕数据、初始化、市场、服务器管理及 Web 这八个插件，另带接收端。查看 [GitHub Releases](https://github.com/lmengx/TsWeb/releases) 时请确认发行说明中的架构。旧版发行包使用不同的目录结构。Cordis 插件市场默认读取[在线发行索引](https://cdn.plugin.tlry.me/market.json)，也支持配置其他来源。市场版本与已安装版本可能不同。

[仓库检查工作流](.github/workflows/cordis-checks.yml)在面向 `main` 的拉取请求或手动运行时执行前端构建、权限检查与部分测试。合入主线不会通过此工作流创建发行包、更新市场、投放 Web 或向游戏服下发 DLL。
