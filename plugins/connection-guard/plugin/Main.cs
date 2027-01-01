using System;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace ConnectionGuard
{
    /// <summary>
    /// ConnectionGuard 独立插件入口。
    ///
    /// 主线程挂起清理、进槽前连接限流与底层畸形包防护。
    ///
    /// 详细根因与方案见同目录 README.md。
    /// </summary>
    [ApiVersion(2, 1)]
    public class ConnectionGuardPlugin : TerrariaPlugin
    {
        public override string Author => "lmx12330";
        public override string Description => "连接防护：畸形包拦截、临时封禁与连接限流";
        public override string Name => "ConnectionGuard";
        public override Version Version => new Version(1, 1, 0, 0);

        public ConnectionGuardPlugin(Main game) : base(game) { }

        private bool _ownsCore;

        public override void Initialize()
        {
            GuardCore.Initialize(this);
            _ownsCore = true;
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && _ownsCore)
            {
                GuardCore.Dispose();
                _ownsCore = false;
            }
            base.Dispose(disposing);
        }
    }
}
