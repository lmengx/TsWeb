using TShockAPI;
using TShockAPI.DB;

namespace TsWebTaskScheduler
{
    /// <summary>
    /// 跨数据库方言兼容助手（SQLite / MySQL / Postgres）。
    ///
    /// TShock 的 TShock.DB 只负责参数绑定（@0/@1 → AddParameter），
    /// SQL 方言差异需要插件自行处理（参考 TShock 源码 GroupManager 的 GetSqlType() switch 模式）。
    ///
    /// 本助手只封装自动任务用到的两个差异：
    ///   - 自增主键列定义
    ///   - 建索引的 IF NOT EXISTS 语义（SQLite/Postgres 原生支持；MySQL 需先查 information_schema.statistics）
    ///
    /// 与 plugins/online-stats/plugin/SqlCompat.cs 同源（都移植自旧版 TsWeb/plugin/SqlCompat.cs），
    /// 但**本件多修了一个旧版缺陷（规格 §12 D28）**：
    ///   旧版的 AutoIncrementIdColumn 只区分 MySQL / 其它，Postgres 会拿到
    ///   `INTEGER PRIMARY KEY AUTOINCREMENT` —— Postgres 没有 AUTOINCREMENT 关键字，
    ///   建表会失败（而失败只写一行控制台日志，任务照样"看起来在跑"但一条记录都不落）。
    ///   这里给出 Postgres 分支（SERIAL）。
    /// </summary>
    public static class SqlCompat
    {
        /// <summary>当前 TShock 数据库类型</summary>
        public static SqlType Kind => TShock.DB.GetSqlType();

        /// <summary>当前 TShock 数据库是否为 MySQL</summary>
        public static bool IsMysql => Kind == SqlType.Mysql;

        /// <summary>
        /// 自增主键列定义（表内唯一 Id 列）。
        /// SQLite: INTEGER PRIMARY KEY AUTOINCREMENT / MySQL: INT AUTO_INCREMENT PRIMARY KEY /
        /// Postgres: SERIAL PRIMARY KEY（旧版缺这一支，见类注释）。
        /// </summary>
        public static string AutoIncrementIdColumn => Kind switch
        {
            SqlType.Mysql => "INT AUTO_INCREMENT PRIMARY KEY",
            SqlType.Postgres => "SERIAL PRIMARY KEY",
            _ => "INTEGER PRIMARY KEY AUTOINCREMENT",
        };

        /// <summary>
        /// 创建索引（带 IF NOT EXISTS 语义）。
        /// SQLite/Postgres 原生支持 CREATE INDEX IF NOT EXISTS；MySQL 不支持该语法，
        /// 改为先查 information_schema.statistics 判断索引是否已存在，再决定是否创建。
        ///
        /// 旧版 TaskScheduler 一个索引都没建（规格 §12 D12）：`WHERE TaskId = ?` 与
        /// `ORDER BY Id DESC` 都是全表扫。本件在 CreateLogTable 之后补建两个索引。
        /// </summary>
        public static void CreateIndexIfNotExists(string indexName, string table, string columns)
        {
            try
            {
                if (IsMysql)
                {
                    using var reader = TShock.DB.QueryReader(
                        "SELECT COUNT(*) AS cnt FROM information_schema.statistics " +
                        "WHERE table_schema = DATABASE() AND table_name = @0 AND index_name = @1",
                        table, indexName);
                    if (reader.Read() && reader.Get<int>("cnt") > 0)
                        return;
                    TShock.DB.Query($"CREATE INDEX {indexName} ON {table} ({columns})");
                }
                else
                {
                    // SQLite / Postgres：原生支持 IF NOT EXISTS
                    TShock.DB.Query($"CREATE INDEX IF NOT EXISTS {indexName} ON {table} ({columns})");
                }
            }
            catch (Exception ex)
            {
                // 并发创建/索引已存在等竞态场景：不阻断主流程，
                // 但**必须留一行日志**（静默吞掉会让"查询很慢"永远查不出原因）
                TShock.Log.ConsoleWarn($"{TaskSchedulerEngine.LogPrefix} 建索引 {indexName} 失败（不影响功能，仅影响查询速度）：{ex.Message}");
            }
        }
    }
}
