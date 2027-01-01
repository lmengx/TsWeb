# Boss 限制

旧版 TSWeb Boss 限制的独立 Cordis 插件，使用 Vue 客户端 API 2，游戏服组件为 `BossLimit.dll`。

## 功能与界面

- **召唤策略**：不限制、按在线人数、需击败过，横向切换且只显示当前模式的参数。28 种 Boss 支持单独允许、禁止或按规则，含附属 NPC 映射。
- **紧凑列表**：Boss 图标、直接切换的三态许可、搜索、主线/事件分类、策略筛选及筛选结果批量设置；窄卡片自适应多列，全部 Boss 直接展示，无需翻页。
- **时间解锁**：按开服日期设置第几天、几点解锁，支持阻止未解锁 Boss 召唤与自然生成。换图后重置开服时间，不修改其他插件的世界进度判定。
- **防逃课**：保留死亡幽灵、退出重进限制、晚入玩家血量补偿及手动解除幽灵。幽灵复活倒计时默认 **60 秒**，可配置 1～3600 秒，开启死亡幽灵需要 SSC。
- 三类设置使用独立页签；显式保存，保存失败保留草稿，离开提醒，切换服务器取消旧请求。当前战斗仅在防逃课页每 10 秒更新。
- 页面使用自己的单一标题与操作栏，避免与宿主重复显示标题。模式卡片、日程和战斗状态统一使用主题配色，同时适配深浅主题。Boss 图标复用现有数据插件资源，资源不可用时显示通用图标。

## 配置与迁移

配置属于当前选中的游戏服，保存在 `<TShock.SavePath>/TSWeb/BossLimit/config.json`。

当前配置规则：只读取本版本配置；缺失时使用默认值，不读取、复制、备份或转换旧版配置。旧版导入统一由 legacy-import 插件显式执行。

保留游戏内 `/bosslimit`、`/进度锁` 以及 `summon`、`quit`、`time` 子命令，命令需要 `tshock.admin`。插件检测到旧版 `TShockData.TShockData` 的程序集确实包含旧 Boss 模块时拒绝初始化，避免重复拦截；迁移前应停用旧版主插件。新版独立反作弊插件即使沿用旧入口类名也可共存。

## 构建与安装

在 Cordis 项目根目录执行：

```powershell
node scripts/pack-plugin.mjs boss-limit --out tmp/boss-limit-release
```

打包脚本构建 C# 和 Vue，并复制本次 DLL 产物。C# 项目依赖仓库中的本地 TShock API，以及共享的 `shared/WorldProgress.cs`。

在目标宿主终端使用 `plugin-install <安装包绝对路径.tgz>` 安装并启用插件，再确认所选游戏服已同步并加载 `BossLimit.dll`。在源码环境中新增目录也需要宿主发现并启用该插件，单独刷新浏览器不会加载后端插件。

Web 权限模块为 `boss-limit.manage`，默认面向超级管理员、管理员和子管理员，并受所选服务器授权范围约束。游戏服 REST 令牌需要 `tsweb.boss-limit.manage`；接口统一位于 `/data/boss-limit/*`，不复用旧版接口。

## 验证

```powershell
node --test plugins/boss-limit/test/*.test.mjs
npm run check:access
```

专项测试覆盖服务端校验与授权、Vue 交互和切服竞态、旧配置迁移、写盘失败回滚、幽灵重连和复活、28 种 Boss 与附属 NPC 许可，以及新版反作弊共存与旧版 Boss 模块冲突检测。

## 1.0.2 玩法设置兼容

本次源码与安装包增加原版硬核排除：死亡、记录恢复、计时复活、手动解除和卸载均不会复活硬核幽灵；已有临时记录只清理。世界 ID 比较复用 `shared/WorldIdentity.cs`，开服时间仍由本插件独立管理。
