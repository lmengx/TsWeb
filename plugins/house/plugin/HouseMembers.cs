using Rests;
using Terraria;
using TShockAPI;

namespace TsWebHouse;

internal static class HouseMembers
{
    internal static bool ValidOperation(string role, string action) =>
        role == "author" ? action == "transfer" : role is "owner" or "user" && action is "add" or "remove";

    internal static object Save(HouseRequest request)
    {
        if (request.Get("world") != Main.worldID.ToString()) return Error("409", "世界已切换，请刷新后重试");
        var house = Utils.GetHouseByName(request.Get("name") ?? "");
        if (house == null) return Error("404", "房屋不存在");
        var role = request.Get("role") ?? "";
        var action = request.Get("action") ?? "";
        if (!ValidOperation(role, action)) throw new ArgumentException("成员操作无效");
        string id;
        if (action == "remove") id = request.Get("accountId") ?? "";
        else
        {
            var name = request.Get("accountName") ?? "";
            if (string.IsNullOrWhiteSpace(name) || name.Length > 100) throw new ArgumentException("请填写完整的游戏账号名");
            var account = TShock.UserAccounts.GetUserAccountByName(name);
            if (account == null) return Error("404", "未找到该游戏账号，请填写已注册的账号名");
            id = account.ID.ToString();
        }
        return Apply(house, role, action, id);
    }

    // Update only the requested role. Compare the persisted value before replacing it,
    // so concurrent database edits cannot silently overwrite another administrator.
    internal static object Apply(House house, string role, string action, string id)
    {
        if (!ValidOperation(role, action) || !int.TryParse(id, out var number) || number <= 0 || number.ToString() != id)
            throw new ArgumentException("成员操作或账号编号无效");
        if (role != "author" && id == house.Author) return Error("409", "房主已拥有完整权限，无需重复添加或移除");
        var field = role == "author" ? "Author" : role == "owner" ? "Owners" : "Users";
        var current = role == "owner" ? house.Owners : house.Users;
        var next = action == "add" ? current.Append(id).Distinct().ToList() : current.Where(x => x != id).ToList();
        if (action == "add" && !current.Contains(id) && next.Count > 200) return Error("400", "每种成员角色最多 200 个账号");
        using var conn = Database.GetConnection();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT COALESCE(" + field + ",'') FROM HousingDistrict WHERE Name=@name AND WorldID=@world";
        cmd.Parameters.AddWithValue("@name", house.Name);
        cmd.Parameters.AddWithValue("@world", Main.worldID.ToString());
        var stored = cmd.ExecuteScalar() as string;
        if (stored == null) return Error("404", "房屋记录不存在，请刷新");
        if (role == "author" ? stored != house.Author : !stored.Split(',', StringSplitOptions.RemoveEmptyEntries).SequenceEqual(current))
            return Error("409", "成员记录已变化，请刷新房屋后重试");
        cmd.CommandText = "UPDATE HousingDistrict SET " + field + "=@value WHERE Name=@name AND WorldID=@world AND COALESCE(" + field + ",'')=@old";
        cmd.Parameters.AddWithValue("@value", role == "author" ? id : string.Join(",", next));
        cmd.Parameters.AddWithValue("@old", stored);
        if (cmd.ExecuteNonQuery() != 1) return Error("409", "成员记录已变化，请刷新后重试");
        if (role == "author") house.Author = id;
        else if (role == "owner") house.Owners = next;
        else house.Users = next;
        return new RestObject() { { "success", true }, { "house", HouseApi.ToHouseDto(house) } };
    }

    private static RestObject Error(string status, string message) => new(status) { { "error", message } };
}
