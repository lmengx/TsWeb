# TSWeb 后台安装器 1.2.0

**新手首选，支持面板服。** 游戏服无需预装 Node.js 或 npm。支持 TShock 6.1 / 6.2.1，适配 Windows x64、Linux glibc x64 和 ARM64。托管平台须允许上传 DLL、写入游戏目录和启动子进程。安装前先备份世界。

## 使用

1. 将 DLL 放入游戏服的 `ServerPlugins`，正常启动 TShock。
2. 在**托管面板的游戏服后台 / 服务器 console** 输入：

   ```text
   tsweb install
   ```

3. 等待私有运行环境自动安装、账号初始化和面板检查完成。插件显示 `admin` 与随机密码，并保存世界、自动重启游戏服。
4. 访问 `http://服务器公网地址:游戏端口/`，使用后台显示的账号密码登录。每次游戏服启动，DLL 自动启动 TSWeb；面板意外退出会间隔重试。
5. 新安装的面板首次登录时会问「要让大家从头开荒吗？」开荒服建议选「开启 SSC · 强制开荒」，再点「保存并继续」。新玩家从本服的初始装备起步，已有的本服角色不会被重置。允许玩家自带装备的服务器可以选择关闭。SSC 不负责检测修改器刷物品。

「稍后设置」会在下次登录时再次提示；「保留原设置，不再提示」不会改动 SSC。已有服务器可在「服务器管理」中打开服务器详情，选择「初始化设置」。更换安装器或修改密码不会给旧服务器补开 SSC。

**托管平台限制自动重启时**，首次安装执行 `tsweb install -manual`。安装完成后在托管面板保存世界并正常重启一次。可与 `-httpport` 一起使用。若禁止执行子进程或使用 Alpine Linux（musl），建议在另一台 Windows 电脑上安装独立面板 EXE，游戏服仍需加载接收端。

有额外可用的公网端口时，可以在首次安装命令中指定 HTTP 端口：

```text
tsweb install -httpport 1234
```

此时访问 `http://服务器公网地址:1234/`。面板监听 `0.0.0.0:1234`，REST 仍只在本机对接；指定端口必须已由托管面板映射或防火墙放行。端口占用、缺失或超出 1–65535 会报错，不会悄悄改用其他端口。省略参数时继续通过游戏端口转发，面板本身只监听本机；显式指定游戏端口也沿用此模式。选择会保存，后续开服自动使用。

首次放入 DLL 时，需先让 TShock 加载插件；安装命令完成后的重启由插件执行。安装失败不会触发重启。

## 离线安装

1. 在能联网的设备打开官网「连接与启动排查 → 离线安装」，按游戏服的平台选择与 DLL 匹配的完整运行包。安装时的控制台提示会列出所需文件名。
2. 在游戏服工作目录下创建 `tsweb-runtime/`，原名上传该 `.tgz`，无需解压。
3. 首次安装输入 `tsweb install`，已装实例输入 `tsweb repair`。校验失败时重新上传对应文件，或移除损坏文件后联网重试。

## 后台命令

| 命令 | 行为 |
| --- | --- |
| `tsweb` / `tsweb help` | 彩色帮助 |
| `tsweb install` | 首次安装、复用游戏端口并配置 REST，保存世界后自动重启 |
| `tsweb install -httpport 1234` | 首次安装时指定独立 HTTP 端口，自动保存并在开服时使用 |
| `tsweb install -manual` | 安装成功后由服主在托管面板手动重启 |
| `tsweb status` | 安装状态、运行环境、面板 PID、端口、路径及最近错误 |
| `tsweb repair` | 检查 Node 和生产依赖，修复缺失或损坏的文件，兼容的旧版可迁移到私有环境 |
| `tsweb update-runtime` | 切换到当前安装器锁定的配套版本，已匹配且完整时不会重装 |
| `tsweb password` | 生成并显示新的 admin 密码 |
| `tsweb password 新密码` | 设置指定密码（6–128 字符）；命令历史可能保存输入，建议随机生成 |
| `tsweb restart` | 已安装后，重新保存世界并重启以加载配置 |
| `tsweb update-tshock` | 下载官方 TShock 6.2.1（Terraria 1.4.5.8），保存世界并自动更新重启 |
| `pr` / `portrouter` | 流量转发菜单，支持 HTTP、系统 SSH、TShock 权限进程终端 |

`tw` 是 `tsweb` 的别名。改密只重启本 DLL 管理的面板，不重启游戏服；旧密码和旧 JWT 会话失效。

安装、下载、改密、重启和更新入口**只注册 `ServerCommand` 后台钩子**，不注册游戏聊天命令，也不提供 REST 管理入口。游戏内输入 `/tsweb install`、`/tsweb password` 不会执行；TShock REST `rawcmd` 即使使用 superadmin 也不能调用。已存在的 TSWeb 账户管理功能仍由面板自己的权限控制。

## 更新 TShock

将本 DLL 放入官方发行版的 `ServerPlugins` 并启动后，在后台执行 `tsweb update-tshock`。TSWeb 面板尚未安装时也可执行。更新器固定使用 `Pryaxis/TShock` 的 `v6.2.1`，此安装器支持 Windows x64 和 Linux glibc x64、ARM64。当前版本达到或超过目标时跳过更新。

下载和 SHA-256 校验期间游戏服继续运行。通过检查后保存世界，待旧进程退出再替换官方程序文件。随后按原参数启动，保留世界、配置、数据库和第三方插件。运行包目录须可写，启动路径须为官方 `TShock.Server` 或 `TShock.Server.exe`。第三方插件需要自行确认兼容性。

旧程序文件与清单保存在发行目录下的 `.tsweb-tshock-update-*/backup` 和 `backup-manifest.json`。替换失败时尝试恢复旧程序并重新启动。托管平台须允许重启接管，使用私有 Node 执行更新，未安装面板时会自动准备所需组件。

## 自动配置

- 内嵌 TSWeb 0.1.3、接收端、公共生产依赖和运行包校验清单。仅为当前游戏服准备私有 Node.js 24.20.0，不改系统 PATH，不安装全局软件。
- 先检查手动上传的离线包，联网时优先下载匹配平台的完整运行包。下载中断可重试和续传。完整运行包不可用时，自动从 Node.js 官方站点和 npm 官方仓库下载固定版本的预编译组件，按内嵌清单校验大小和 SHA-256。全程不执行 npm 命令。
- 升级旧版时先备份安装记录、数据和插件，停服更换 DLL，开服后执行 `tsweb repair`。若依赖锁文件不匹配，保留原安装并提示更换配套版本。后续运行环境升级需先更换包含新版本清单的 DLL，再执行 `tsweb update-runtime`。只切换运行环境和依赖，检查面板正常后才写入安装记录。失败时回退，成功后旧文件留在 `tsweb-managed.runtime-backup-*`。
- 安装到游戏服工作目录下 `tsweb-managed/`，不会覆盖现有的 `tsweb/` 或接管其他面板进程。
- 默认 Web 绑定 `127.0.0.1`，优先使用 7878，通过游戏端口转发；指定 `-httpport` 后直接监听该端口的 `0.0.0.0`，保留已有转发规则。REST 优先复用已有有效端口，否则从 7879 起选空闲端口，避开游戏和 Web 端口。
- 启用 TShock REST，生成随机应用 token；保留已有 token 和其他配置。
- 安装或更新 `ServerPlugins/TsWebHost.dll`，保留相同或更新版本。
- 自动创建 TSWeb 的“本机 TShock”服务器项，填入本机 REST 端口和 token，重启后自动完成 REST / Host SSE 对接及基础插件同步。
- 自带 PortRouter 监听器；检测到已有 `PortRouter` / `TsWebTrafficForward` 时复用现有插件及配置。保留 SSH、进程终端、接入凭据和限额。默认启用游戏端口的 HTTP 转发并指向新面板；指定独立 HTTP 端口时保留现有转发规则。
- SSH 和进程终端在全新配置中默认关闭；需要时在 `pr` 菜单生成接入凭据并开启。TSWeb 的 admin 密码与运维接入凭据分别管理。

重复执行 `install` 不覆盖账号或配置，也不重复下载。`password` 管理的是本 DLL 安装的 `tsweb-managed` 实例，不自动接管以前手工安装的 TSWeb。

## 数据与恢复

| 路径（相对游戏服工作目录） | 内容 |
| --- | --- |
| `tsweb-managed/runtime/` | 私有 Node.js、许可和文件清单 |
| `tsweb-managed/node_modules/` | 预构建生产依赖 |
| `tsweb-runtime/` | 离线运行包和可复用下载缓存 |
| `tsweb-managed/credentials.json` | admin 登录凭据及 REST 恢复信息 |
| `tsweb-managed/data/` | TSWeb 账户和业务数据 |
| `tsweb-managed/logs/panel-日期.log` | 面板运行日志 |
| `<TShock 保存目录>/TSWebInstaller/installation.json` | 安装记录，不要公开（包含 REST token） |
| `<TShock 保存目录>/TSWebInstaller/backups/` | 配置激活前的文件备份与清单 |
| `<TShock 保存目录>/TrafficForward/` | 流量转发配置、console 设置、终端证书 |

Linux 凭据文件使用 0600，管理目录使用 0700。Windows 使用所在目录的 ACL；不要将包含凭据的文件放入网站静态目录或公开打包。

安装先在独立临时目录完成下载、初始化及健康检查，再备份并激活配置；激活失败会恢复原始配置和文件。准备阶段失败会清理暂存目录，已下载的运行包及断点保留在缓存中，解决问题后可再次安装。

如果配置已激活但自动重启尚未完成，检查 `tsweb status` 和日志，修复后可输入 `tsweb restart`，或从托管面板正常重启一次。不要在安装过程中同时用 `pr` 修改配置。

Linux 在正常保存、退出和插件清理之后用 `execv` 原位重新启动，保留 PID、环境和后台连接。Windows 用继承原 console 的 Node 助手等待旧游戏退出，再用原参数和世界路径启动。Windows 托管平台若在旧游戏进程退出时强制清理整组子进程，需要平台的重启策略配合；DLL 不能绕过平台的进程生命周期限制。

## 构建与验证

载荷生成只接受独立的已编译生产运行包（包含 `src/`、`shared/`、生产 `plugins/`、`resources/TsWebHost.dll` 和 `package*.json`），拒绝私密文件、符号链接与非运行目录：

```text
node plugins/tsweb-installer/tools/build-runtime.mjs --source 已验证的运行包目录
node plugins/tsweb-installer/tools/build-engine.mjs
dotnet build plugins/tsweb-installer/TSWebInstaller.csproj -c Release
dotnet run --project plugins/tsweb-installer/test/CoreHarness -c Release -- --prepare
dotnet run --project plugins/tsweb-installer/test/CoreHarness -c Release -- --prepare --online
pwsh -File plugins/tsweb-installer/tools/package.ps1
```

构建机使用 Node.js 24、npm 和 .NET 9 SDK。完整运行包位于 `output/tsweb-installer/engines/`，发行时将三个带平台名的 TGZ 部署到 `https://cdn.plugin.tlry.me/releases/runtime/`，并将独立副本导入官网的离线下载区。`common.tgz` 和 `manifest.json` 会在构建时嵌入 DLL。不要向服主分发构建缓存或测试目录。

`test/verify-native.mjs` 在临时目录复制真实 TShock 和测试世界，检查后台安装、自动重启、同端口访问、REST / SSE 对接、改密和 rawcmd 拒绝。Windows 应在终端使用 `--console-tty`，根据测试输出的 `CONSOLE_INPUT_REQUIRED` 输入对应命令；不会操作原分发目录或用户运行中的游戏服。

`test/RestartHarness` 用独立 Linux 子进程验证实际 `ProcessExit → execv`，检查 PID、工作目录、环境变量和 stdin/stdout 保持不变，不重启运行中的游戏服。
