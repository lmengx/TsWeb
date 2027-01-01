using Rests;
using System;
using System.Collections.Generic;
using TShockAPI;
using TShockAPI.DB;

namespace TsWebBase
{
    /// <summary>
    /// 组管理（Base.dll）：用户组的增删改查 + 单条权限增删。
    ///
    /// 为什么不直接用 TShock 原生 REST（/v2/groups/*）：
    ///   1. 原生没有「单条权限增删」端点。/v2/groups/update 的 permissions 是整表覆盖，
    ///      用「读-改-写」实现单条增删存在并发竞态，会丢权限。
    ///   2. 原生完全不暴露 prefix/suffix（AddGroup 的 SQL 只写 GroupName/Parent/Commands/ChatColor 四列）。
    /// 因此这里照搬旧版 TSWeb 的 GroupOP 做法：自建端点，直接封装 TShock.Groups 官方 API。
    /// 官方 API 会同时写库并同步内存缓存（TShock.Groups.groups），
    /// 若绕过它直接改库，/user group 等指令按内存缓存查找会拿到陈旧数据。
    ///
    /// 参数名与旧版保持一致（groupName / parent / commands / chatColor / prefix / suffix / permission），
    /// 后端 base 插件只做转发，无需字段映射。
    /// </summary>
    public static class GroupRoutes
    {
        /// <summary>GET /data/base/groups/list —— 全部用户组（含 prefix/suffix，原生 list 只给 3 个字段）。</summary>
        public static object List(RestRequestArgs args)
        {
            try
            {
                var db = TShock.DB;
                var groups = new List<object>();

                using (var reader = db.QueryReader("SELECT * FROM GroupList"))
                {
                    while (reader.Read())
                    {
                        groups.Add(new
                        {
                            GroupName = reader.Get<string>("GroupName"),
                            Parent = reader.Get<string>("Parent") ?? "",
                            Commands = reader.Get<string>("Commands") ?? "",
                            ChatColor = reader.Get<string>("ChatColor") ?? "",
                            Prefix = reader.Get<string>("Prefix") ?? "",
                            Suffix = reader.Get<string>("Suffix") ?? ""
                        });
                    }
                }

                return new RestObject()
                {
                    { "groups", groups }
                };
            }
            catch (Exception ex)
            {
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>GET /data/base/groups/get?groupName= —— 组详情。</summary>
        public static object Get(RestRequestArgs args)
        {
            try
            {
                var groupName = args.Parameters["groupName"];
                if (string.IsNullOrEmpty(groupName))
                {
                    return new RestObject("400") { { "error", "groupName is required" } };
                }

                var db = TShock.DB;

                using (var reader = db.QueryReader("SELECT * FROM GroupList WHERE GroupName = @0", groupName))
                {
                    if (reader.Read())
                    {
                        return new RestObject()
                        {
                            { "groupName", reader.Get<string>("GroupName") },
                            { "parent", reader.Get<string>("Parent") ?? "" },
                            { "commands", reader.Get<string>("Commands") ?? "" },
                            { "chatColor", reader.Get<string>("ChatColor") ?? "" },
                            { "prefix", reader.Get<string>("Prefix") ?? "" },
                            { "suffix", reader.Get<string>("Suffix") ?? "" }
                        };
                    }
                }

                return new RestObject("404") { { "error", "Group not found" } };
            }
            catch (Exception ex)
            {
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>GET /data/base/groups/create —— 创建组（prefix/suffix 需经 UpdateGroup 二次补齐）。</summary>
        public static object Create(RestRequestArgs args)
        {
            try
            {
                var groupName = args.Parameters["groupName"];
                if (string.IsNullOrEmpty(groupName))
                {
                    return new RestObject("400") { { "error", "groupName is required" } };
                }

                var parent = args.Parameters["parent"] ?? "";
                var commands = args.Parameters["commands"] ?? "";
                var chatColor = args.Parameters["chatColor"] ?? "";
                var prefix = args.Parameters["prefix"] ?? "";
                var suffix = args.Parameters["suffix"] ?? "";

                // 经官方 API 创建：写库 + 同步内存缓存（TShock.Groups.groups），
                // 否则 /user group 等指令按内存缓存查找时找不到新建的组
                if (TShock.Groups.GroupExists(groupName))
                {
                    return new RestObject("409") { { "error", "Group already exists" } };
                }

                TShock.Groups.AddGroup(groupName, parent, commands, chatColor);

                // AddGroup 的 SQL 仅写 GroupName/Parent/Commands/ChatColor 四列，
                // Prefix/Suffix 需要再经 UpdateGroup 补齐（同样会同步内存缓存）
                if (!string.IsNullOrEmpty(prefix) || !string.IsNullOrEmpty(suffix))
                {
                    // 官方签名顺序：UpdateGroup(name, parentname, permissions, chatcolor, suffix, prefix)
                    TShock.Groups.UpdateGroup(groupName, parent, commands, chatColor, suffix, prefix);
                }

                return new RestObject() { { "response", "Group created successfully" } };
            }
            catch (GroupExistsException)
            {
                return new RestObject("409") { { "error", "Group already exists" } };
            }
            catch (Exception ex)
            {
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>GET /data/base/groups/delete?groupName= —— 删除组。</summary>
        public static object Delete(RestRequestArgs args)
        {
            try
            {
                var groupName = args.Parameters["groupName"];
                if (string.IsNullOrEmpty(groupName))
                {
                    return new RestObject("400") { { "error", "groupName is required" } };
                }

                // 经官方 API 删除：同步移除内存缓存，避免删除后组仍可用/引用悬空
                var result = TShock.Groups.DeleteGroup(groupName);
                if (result.Contains("has been deleted successfully"))
                {
                    return new RestObject() { { "response", "Group deleted successfully" } };
                }
                if (result.Contains("doesn't exist"))
                {
                    return new RestObject("404") { { "error", "Group not found" } };
                }

                return new RestObject("500") { { "error", result } };
            }
            catch (Exception ex)
            {
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>
        /// GET /data/base/groups/update?groupName=&amp;parent=&amp;chatColor=&amp;prefix=&amp;suffix=
        /// 未传的字段沿用当前值；权限不在本端点修改（走 permission/add|remove），避免整表覆盖丢权限。
        /// </summary>
        public static object Update(RestRequestArgs args)
        {
            try
            {
                var groupName = args.Parameters["groupName"];
                if (string.IsNullOrEmpty(groupName))
                {
                    return new RestObject("400") { { "error", "groupName is required" } };
                }

                // 经官方 API 更新（写库 + 同步内存缓存 + 父组校验/防环）
                var group = TShock.Groups.GetGroupByName(groupName);
                if (group == null)
                {
                    return new RestObject("404") { { "error", "Group not found" } };
                }

                // 未传的字段沿用当前值；前端更新时不传 commands，故必须保留现有权限
                var parent = args.Parameters["parent"] ?? group.ParentName;
                var chatColor = args.Parameters["chatColor"] ?? group.ChatColor;
                var prefix = args.Parameters["prefix"] ?? group.Prefix;
                var suffix = args.Parameters["suffix"] ?? group.Suffix;
                var permissions = group.Permissions;

                // 官方签名顺序：UpdateGroup(name, parentname, permissions, chatcolor, suffix, prefix)
                TShock.Groups.UpdateGroup(groupName, parent, permissions, chatColor, suffix, prefix);

                return new RestObject() { { "response", "Group updated successfully" } };
            }
            catch (GroupNotExistException)
            {
                return new RestObject("404") { { "error", "Group not found" } };
            }
            catch (Exception ex)
            {
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>GET /data/base/groups/permission/add?groupName=&amp;permission= —— 单条加权限。</summary>
        public static object AddPermission(RestRequestArgs args)
        {
            try
            {
                var groupName = args.Parameters["groupName"];
                var permission = args.Parameters["permission"];

                if (string.IsNullOrEmpty(groupName) || string.IsNullOrEmpty(permission))
                {
                    return new RestObject("400") { { "error", "groupName and permission are required" } };
                }

                // 经官方 API 添加：同步更新内存 Group.Permissions（含去重/否定权限处理）
                var result = TShock.Groups.AddPermissions(groupName, new List<string> { permission });
                if (result.Contains("doesn't exist"))
                {
                    return new RestObject("404") { { "error", "Group not found" } };
                }
                if (string.IsNullOrEmpty(result))
                {
                    return new RestObject("500") { { "error", "Failed to add permission" } };
                }

                return new RestObject() { { "response", "Permission added successfully" } };
            }
            catch (Exception ex)
            {
                return new RestObject("500") { { "error", ex.Message } };
            }
        }

        /// <summary>GET /data/base/groups/permission/remove?groupName=&amp;permission= —— 单条删权限。</summary>
        public static object RemovePermission(RestRequestArgs args)
        {
            try
            {
                var groupName = args.Parameters["groupName"];
                var permission = args.Parameters["permission"];

                if (string.IsNullOrEmpty(groupName) || string.IsNullOrEmpty(permission))
                {
                    return new RestObject("400") { { "error", "groupName and permission are required" } };
                }

                // 经官方 API 移除：同步更新内存 Group.Permissions
                var result = TShock.Groups.DeletePermissions(groupName, new List<string> { permission });
                if (result.Contains("doesn't exist"))
                {
                    return new RestObject("404") { { "error", "Group not found" } };
                }
                if (string.IsNullOrEmpty(result))
                {
                    return new RestObject("500") { { "error", "Failed to remove permission" } };
                }

                return new RestObject() { { "response", "Permission removed successfully" } };
            }
            catch (Exception ex)
            {
                return new RestObject("500") { { "error", ex.Message } };
            }
        }
    }
}
