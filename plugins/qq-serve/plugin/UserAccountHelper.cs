using System;
using TShockAPI;
using TShockAPI.DB;

namespace TsWebQqBind
{
    /// <summary>
    /// 账号名解析辅助：统一"仅大小写不同"账号的匹配规则。
    /// 与旧版 plugin/UserAccountHelper.cs、以及 cordis 侧 base 插件同名类完全一致：
    ///   1. 精确大小写优先（命中唯一约束索引，行为与 TShock 原生一致）；
    ///   2. 无精确匹配时按大小写不敏感兜底，取 ID 最小的（先注册的）账号。
    ///
    /// 为什么必须复制而不是引用：base 与本插件是两个独立 DLL，进程内不共享类型；
    /// 两边都各自持有同名助手，避免跨 DLL 耦合（设计 §7.3 的取舍）。
    /// </summary>
    public static class UserAccountHelper
    {
        /// <summary>按名字解析账号：先精确匹配，再大小写不敏感兜底（取 ID 最小）。找不到返回 null。</summary>
        public static UserAccount? FindUserAccountByName(string? name)
        {
            if (string.IsNullOrEmpty(name)) return null;

            try
            {
                var exact = TShock.UserAccounts.GetUserAccountByName(name);
                if (exact != null) return exact;
            }
            catch
            {
                // 降级到兜底查询
            }

            try
            {
                using var res = TShock.DB.QueryReader(
                    "SELECT ID FROM Users WHERE LOWER(Username) = LOWER(@0) ORDER BY ID LIMIT 1", name);
                if (res.Read())
                {
                    return TShock.UserAccounts.GetUserAccountByID(res.Get<int>("ID"));
                }
            }
            catch
            {
                // 表结构异常等情况：返回 null，由调用方按"找不到账号"处理
            }

            return null;
        }
    }
}
