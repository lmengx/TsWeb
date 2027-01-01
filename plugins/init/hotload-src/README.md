# 热接入组件源码（hotload-src）

本目录是 Windows x64 首次热接入组件的**源码**：`Bootstrap`（托管引导）、`Adapter`（在游戏线程内建 TsWebHost 并接管 REST）、`Injector`（远程注入器）、`native/bootstrap.cpp`（原生桥）。

发行构建由 `scripts/build-local-hotload.mjs` 调用：三个 `dotnet build` + 一次 `cl`，产物连同 `manifest.json` 落到 `resources/hotload/`。目录本身由 `scripts/pack-plugin.mjs` 的 `SKIP_ROOT_DIRS` 排除，**不会进入任何发行包或市场包**。

## 来历（重要）

这套源码在 2026-10-28 之前**从未入库**，仓库里只有 `resources/hotload/*.dll|exe` 的预编译产物，因此发行构建不可复现。补回的方式分两部分：

| 部分 | 来源 | 说明 |
|---|---|---|
| `native/bootstrap.cpp` | 原生桥原型 | 逻辑、错误码（0xe001/0xe002/0xe003-0xe006/0xe010-0xe012，含 HRESULT 透传）、显式 `DllMain`、无原生异常保护，全部沿用原文；只把托管类型名从 `TsWeb.FirstLoad.*` 改成 `TsWeb.LocalHotload.*`，并把原型依赖的三个框架头文件换成文件内的最小声明（避免在仓库里转存 Windows SDK / .NET 头文件） |
| `Bootstrap/Entry.cs`、`Adapter/Activation.cs`、`Injector/Program.cs`、`shared/Request.cs` | **从发行二进制反编译恢复**（ilspy） | 这是最终逻辑本身：比原型多了请求文件校验（PID/启动时间/可执行文件/Host SHA-256/MVID）、进程闸门信号量、`Tainted` 标记、65536 字节上限与回执原子落盘。 |

## 2026-10-31：同进程接收端热替换

原来 `Entry` 发现进程里已有不同 MVID 的 `TsWebHost` 就直接回 `phase: upgrade-required`，一键接入只能落盘新 DLL、要求重启。现在改为：

- `SharedContext` 每次注入新建一个独立 ALC（名带随机后缀），`TsWebHost` 的解析规则是“同 MVID 才复用，否则从发行包路径 `LoadFromAssemblyPath`”；
- `Activation` 按 MVID 分流：唯一且匹配 → 原样复用；只有旧版 → `replaceOld`，在游戏线程（或选世界阶段）先 `RetireOldReceivers()`（停 REST 传输、注销钩子、排空动作、移出 `ServerApi.plugins`）再装载新版，回执带 `replaced` / `retiredReceivers`；
- 替换失败会 `Tainted` 并明确提示“旧版接收端已卸载，请重启一次 TShock”。

程序集本身无法卸载，旧 Host 会留在进程内存里但不再持有 REST、钩子或容器。因为替换依赖版本身份可区分，接收端版本号随之升到 2.3.5，`resources/TsWebHost.dll` 与 `resources/hotload/` 必须整套重编。

因此本目录的托管半是"最终版等价物"，原生半是"原型原文 + 改名"。重编后的 DLL 字节与既有发行包不同（编译器与命名差异），但 `manifest.json` 每次构建重算，整套一起发行即可；**不要**把新编的组件与旧发行包的 `resources/TsWebHost.dll` / 旧 `manifest.json` 混搭。

## 与原型/发行二进制的一处已知差异

发行二进制里在 RVA `0x15B0` 处还有一段非导出代码块，无法从唯一导出入口 `FirstLoadBootstrap` 到达，原型里也没有对应实现，故未复现。

## 构建

```powershell
node scripts/build-local-hotload.mjs `
  --source plugins/init/hotload-src `
  --host-dll resources/TsWebHost.dll `
  --api-dir <TShock API 目录> `
  --out resources/hotload
```

`--out` 必须是空目录（脚本会拒绝与既有包混合）。产物清单固定 11 项：3 组 `dll/deps.json` + `Injector.exe` + `Injector.runtimeconfig.json` + `Native.dll` + `LICENSE.runtime.txt` + `manifest.json`。

## 验证

- 编译级：上面的命令必须 0 错误，且产物清单与 `manifest.json` 的 `files` 逐项哈希一致。
- 链路级：`scripts/verify-local-hotload.mjs --allow-game-processes` 在隔离的 TShock 副本上注入并校验回执（只清理自己创建的进程）。
