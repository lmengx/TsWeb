# 游戏原始表情数据

从本机 Terraria **1.4.5.8** 客户端导出；来源与 SHA-256 记录在 `catalog.json`。原始美术资源属于 Terraria / Re-Logic。

- `atlas.png`：`Content/Images/Extra_48.xnb` 的无损 RGBA 解码，272 × 1092；XNA 预乘 Alpha 已转为浏览器使用的直通 Alpha。
- `catalog.json`：151 个真实 ID、程序常量名、游戏内中文/英文名称、7 个原始分类、帧坐标、原始帧间隔及源文件摘要。
- `frames/0.png` 至 `frames/150.png`：每个表情的两帧透明图，68 × 28；单帧 34 × 28。
- `bubble.png`：原始气泡背景。绘制时先画气泡，再画透明表情帧；按整数倍放大并使用 `image-rendering: pixelated`。
- `contact-sheet.png`：带气泡的第一帧总览，按 ID 从左至右、从上至下排列，12 列。

分类来自 `UIEmotesMenu.GetEmotes*` 的顺序，并包含所有条件解锁项；管理选择器不按当前世界进度隐藏条目。名称来自程序集嵌入的 `EmojiName` 本地化数据，没有手工猜测或替换为 Unicode 表情。151–255 不属于此客户端的图集，保留自定义 ID 输入时应明确标记“无原始预览”，不可显示错误图像。

## 重新导出

需要 Python + Pillow、.NET 9、`ilspycmd`，以及包含 XNB LZX 解码器的 `MonoGame.Framework.dll`；不需要运行游戏或连接服务器。

```powershell
python plugins/emote-command/tools/export-emotes.py `
  --game 'ABSOLUTE_PATH/Terraria' `
  --monogame 'ABSOLUTE_PATH/MonoGame.Framework.dll'
```

工具从游戏程序元数据读取 ID 和版本，从嵌入资源读取名称，并检查实际绘制代码与帧布局；遇到不同布局即停止。工具不复制游戏程序、反编译源码或整个本地化资源进插件。正式选择器已接入方案 2「分类图鉴」：7 个分类全部展开，分类间距 12px；构建时内联原始图集，不依赖本机游戏目录。
