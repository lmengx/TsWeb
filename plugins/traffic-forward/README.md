# 流量转发 1.0.1

在 TShock 游戏端口接受游戏、HTTP 与凭据保护的运维流量。监听器参考 `TsWeb/plugin-son/PortRouter` 的 OTAPI `CreateTcpListener` 方案，HTTP 在进槽前分流，游戏继续使用原始 TcpClient 与 TShock 自身 Socket 实现，保留玩家来源 IP。

## 两种运维模式

| 模式 | 服务端依赖 | 登录要求 | 能力 |
| --- | --- | --- | --- |
| 系统 SSH 转发 | TShock 所在环境的 sshd / Windows OpenSSH Server | 插件接入凭据 + 原有系统 SSH 账户/密钥 | 原样透传 SSH；可使用常规 SSH、SFTP 及交互终端 |
| TShock 进程终端 | 无需 sshd，不需要系统 SSH 账户 | 插件接入凭据 + 固定 TLS 证书指纹 | 以 TShock 的 OS 账号执行行式 shell 或单条命令，返回输出和退出码 |

两种模式可同时开启，默认均关闭。进程终端使用 Windows PowerShell 或 Linux `/bin/sh`，不提权，不能突破面板容器或宿主机原本授予 TShock 的权限；它不是标准 SSH 服务，不支持 PTY、全屏编辑器或 SFTP。

公网仅需映射游戏 TCP 端口；HTTP、SSH 的目标固定为 TShock 所在网络命名空间的 `127.0.0.1`。插件不安装 SSH 服务、不修改防火墙，也不转发到任意外部目标。

## TSWeb 安装

1. 在 Cordis + Vue 宿主的已安装插件中导入 `traffic-forward-1.0.1.tgz`，启用并同步至目标服务器。
2. 首次安装、替换旧 PortRouter 或切换 DLL 版本后，重启一次 TShock，使游戏监听器在启动时接管。晚加载会明确显示“等待重启”，不能据此认为转发已生效。
3. 在“更多插件 → 流量转发”读取真实监听状态。HTTP 默认转发到 TShock 的 `RestApiPort`；可改为本机面板端口。
4. 在“运维接入”生成凭据，安全保存，再开启需要的运维入口。

管理页面与所有管理 API 统一属于 `traffic-forward.manage` 服务器模块，默认 superadmin。显式委派该模块意味着允许管理目标服务器的系统级运维入口。游戏服 REST token 需要 `tshock.rest.manage`。

## 独立 TShock DLL

将 `standalone/bin/Release/net9.0/PortRouter.dll` 放入 TShock 的 `ServerPlugins/`，重启服务器。不依赖 TSWeb 或 Base；面板版 `TsWebTrafficForward.dll` 与独立版、旧 PortRouter **只能安装一个**。

在 TShock **console** 输入 `portrouter` 或 `pr`，进入彩色分层菜单。每个选项独占一行，当前状态与操作结果使用颜色和文字双重标记，不再打印 JSON 或反复重刷整个菜单。

| 编号 | 操作 |
| --- | --- |
| 1 | 开始设置：首次使用向导，选择进程终端、系统 SSH 或仅 HTTP |
| 2 | HTTP：明确开启/关闭、目标端口与连通性检测 |
| 3 | 进程终端：开启/关闭、接入步骤、凭据管理 |
| 4 | 系统 SSH：本机端口、预检、开关与接入步骤 |
| 5 | 会话与事件：按 # 编号断开、分页、最近事件 |
| 6 | 高级设置：总开关、并发、各项超时、颜色模式 |
| 7 | 详细状态：人类可读的入口状态、账号、流量和错误 |

首次使用推荐：`pr` → `1 开始设置` → `1 进程终端`。按提示生成凭据，保存后按回车，再确认开启终端。随后输入 `3 接入步骤与命令`，填写面板提供的公网地址与映射端口，再显示可复制命令。不需要系统 SSH 密码，也不会把本机地址误当成公网地址。

- `0` / `back` 返回上级；在输入字段时取消本次输入。HTTP 端口字段中的 `0` 仍代表自动 REST。
- `exit` / `quit` 直接退出菜单，恢复普通 TShock console；`pr` 可随时返回首页。
- `help` 重显本页，非法数值在当前字段重试，不会丢失上下文；已有设置不重复保存。
- `pr status`、`pr terminal`、`pr ssh`、`pr http`、`pr sessions` 支持直接进入对应页面。
- 绿色表示开启/完成，青色表示选项和可输入信息，黄色表示需要处理/确认，红色表示错误；同时始终显示文字，不能依赖颜色判断。
- 默认使用 ANSI 颜色，Windows 原生控制台自动尝试启用 VT；`color off` 或 `pr color off` 切换纯文本，`color ansi` 强制彩色，`color auto` 恢复自动。外观和公网接入信息单独保存到 `TrafficForward/console.json`，不触发连接断开。
- 生成凭据后单独停留在凭据区，等待保存确认，不会立刻刷菜单把凭据淹没；取消轮换不会使旧凭据失效。
- 系统 SSH 开启前先检测本机目标端口。目标不存在时提示使用进程终端，不再无反馈地“开启”。端口可达也不表示系统 SSH 账号已经验证。

console 菜单通过 TShock ServerCommand hook 工作，不另起读取标准输入的线程，不吞菜单外的普通命令。

## 运维电脑连接

复制 `tools/port-router-client.py` 到运维电脑，需要 Python 3.9+，没有额外 Python 包依赖。下列命令在该文件所在目录执行。

将生成的 64 位十六进制凭据写入仅当前用户可读的文件，然后通过 `--credential-file` 指定；也可在运维电脑设置 `TSWEB_FORWARD_SECRET` 环境变量。不要将凭据作为命令行参数或写入仓库。

### 无系统 SSH 账号：进程终端

从可信 TSWeb 页面复制 `terminalFingerprint`；独立 console 可在“进程终端 → 接入步骤与命令”取得包含固定 TLS 指纹的连接命令。

```powershell
python port-router-client.py --host game.example.com --port 7777 --credential-file .\router-credential.txt --terminal --fingerprint 这里替换为64位TLS指纹
python port-router-client.py --host game.example.com --port 7777 --credential-file .\router-credential.txt --exec "Get-Location" --fingerprint 这里替换为64位TLS指纹
```

Linux 运维电脑使用 `python3`；Linux 游戏服单条命令示例为 `--exec "pwd; id"`。交互模式输入 shell 命令，输入 `exit` 结束；它提供行式交互，不是伪终端。证书缺失或更换时指纹会变化，须从可信管理通道重新核对，不提供跳过指纹的选项。

### 有系统 SSH 账号：原有 SSH 转发

可以先在运维电脑开启仅回环监听的中继，然后使用常规 SSH / SFTP 工具：

```powershell
python port-router-client.py --host game.example.com --port 7777 --credential-file .\router-credential.txt --listen 2222
ssh -p 2222 -o HostKeyAlias=game.example.com-system-ssh 系统用户名@127.0.0.1
```

也可用 OpenSSH 的 ProxyCommand（预先设置 `TSWEB_FORWARD_SECRET`）：

```powershell
ssh -o "ProxyCommand=python port-router-client.py --host game.example.com --port 7777" -o HostKeyAlias=game.example.com-system-ssh 系统用户名@game.example.com
```

服务器端默认只连接本机 22 端口，可在界面或 console 修改。不能直接使用 `ssh -p 游戏端口`，必须先完成插件隧道认证。保留 OpenSSH 主机密钥核对；不要关闭 HostKey 检查。

## 状态与安全边界

- HTTP、WebSocket、SSE 按原始字节转发，保留上游服务的认证；普通 HTTP 不会由本插件自动加密或自动登录。
- 首次连接有 256 个并行分类槽和 32 个握手槽，慢连接不串行阻塞 accept。请求头最大 16 KiB；目标连接超时 3 秒。
- SSH / 进程终端先完成绑定连接随机 nonce 与入口路径的 HMAC-SHA256 挑战，不传接入凭据原文。系统 SSH 后续使用原本的 SSH 加密与认证。
- 进程终端额外建立 TLS 1.2/1.3，固定服务器证书 SHA-256；TLS 内再次挑战认证，防止仅转发外层挑战窃取终端权限。
- 同一来源 1 分钟窗口内 5 次错误证明后限流。运维总并发默认 4，空闲默认 900 秒。界面支持查看/断开会话；统计和最近事件仅保存在内存中，重启清零，不记录终端命令内容和凭据。
- 配置原子写入 `TShock.SavePath/TrafficForward/config.json`。只保存随机凭据的派生 key；该 key 同样敏感，须保护目录访问权限。Linux 配置和证书文件使用 0600，Windows 继承当前账号目录 ACL。
- 证书私钥位于同目录 `terminal.pfx`。请备份并保护，不能放入插件包或源码。
- 仅断开受影响的运维会话：关闭系统 SSH 或修改其端口只断开 SSH；关闭进程终端只断开终端并终止子进程树；轮换凭据、暂停总开关才断开两种运维。HTTP、超时或并发设置变化不再强制断开无关的运维连接。已有 HTTP 连接（含 keep-alive、SSE）保留到自然结束或空闲超时，避免切断正在返回配置或一次性凭据的管理请求；新 HTTP 连接使用新配置。停用 HTTP 后，仅通过游戏端口管理的面板可能失联，可从 TShock console 的 pr 菜单恢复。
- 停用/卸载会关闭转发；已有监听器继续让游戏连接通过。重新启用或更新 DLL 之后，页面提示等待重启时必须重启 TShock 完成监听器换代。不能通过热同步状态推断游戏监听器已替换。

## 构建、验证与本地预览

在仓库根目录执行下列命令。

```powershell
dotnet build plugins/traffic-forward/plugin/TsWebTrafficForward.csproj -c Release
dotnet build plugins/traffic-forward/standalone/PortRouter.csproj -c Release
node scripts/build-client.mjs traffic-forward
node --test plugins/traffic-forward/test/*.test.mjs
dotnet run --project plugins/traffic-forward/test/RouterHarness -c Release
node scripts/check-access.mjs
node scripts/pack-plugin.mjs traffic-forward --out output/traffic-forward
```

构建需 .NET 9+ SDK 与匹配游戏版本的 TShock / OTAPI 引用；可用 `-p:TsWebApiDir=完整目录` 替换引用位置。面板和独立 DLL 共用网络、认证、终端和菜单代码，无额外第三方 DLL 依赖。

```powershell
node plugins/traffic-forward/test/preview/server.mjs
```

预览地址 `http://127.0.0.1:4317/`；独立控制台真实 ANSI 输出回放为 `http://127.0.0.1:4317/console-preview`（先运行 RouterHarness 检查生成回放，不含凭据原文）。界面使用真实 Vue 组件与 .NET 转发核心，监听的全部测试端口仅绑定回环：游戏协议入口 17777、HTTP 目标 17878、管理端 18780、SSH 回声桩 12222。不是实际 Terraria 服务器，SSH 回声桩也不是完整 sshd。进程终端默认关闭，启用后实际以本地预览进程账号执行。

预览数据位于工作区 `tmp/traffic-forward-preview/`，不改动已有账户或游戏服配置。Ctrl+C 同时停止前端和测试后端。生产安装仍需在真实 TShock 冷启动后验证游戏客户端入服与实际 SSH 账户登录。
