using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace TsWebBase
{
    /// <summary>
    /// JSON Patch（RFC 6902）最小实现：add / remove / replace。
    /// 路径用 JSON Pointer（/a/b/0）。用于玩家文档的自由编辑：
    /// 前端把任意字段改动生成 ops 数组，服务端统一应用，避免为每个字段写接口。
    /// </summary>
    public static class JsonPatch
    {
        /// <summary>应用一组 patch 操作到目标文档；任一操作失败立即抛出 PatchException（400）。</summary>
        public static void Apply(JToken target, JArray ops)
        {
            if (ops == null) throw new PatchException("ops 不能为空");
            foreach (var opToken in ops)
            {
                if (opToken is not JObject op)
                    throw new PatchException("每个操作必须是对象 { op, path, value }");

                var opName = (string?)op["op"] ?? "";
                var path = (string?)op["path"] ?? "";
                if (opName is not ("add" or "remove" or "replace"))
                    throw new PatchException($"不支持的 op: {opName}（仅支持 add/remove/replace）");

                var tokens = ParsePointer(path);
                ApplyOne(target, opName, tokens, op["value"]);
            }
        }

        /// <summary>JSON Pointer 解析：/a/b/0 → ["a","b","0"]；空/根返回空数组。</summary>
        private static List<string> ParsePointer(string pointer)
        {
            var tokens = new List<string>();
            if (string.IsNullOrEmpty(pointer)) return tokens;
            if (!pointer.StartsWith("/")) throw new PatchException($"非法 JSON Pointer: {pointer}");
            foreach (var raw in pointer.Substring(1).Split('/'))
            {
                tokens.Add(raw.Replace("~1", "/").Replace("~0", "~"));
            }
            return tokens;
        }

        private static void ApplyOne(JToken root, string opName, List<string> tokens, JToken? value)
        {
            if (tokens.Count == 0)
                throw new PatchException("path 不能指向根文档");

            // 沿路径下钻到父节点，最后一个 token 为字段名/索引
            JToken parent = root;
            for (int i = 0; i < tokens.Count - 1; i++)
            {
                parent = Descend(parent, tokens[i], createIfMissing: opName == "add" && i == tokens.Count - 2);
            }
            var last = tokens[tokens.Count - 1];

            if (parent is JObject obj)
            {
                var exists = obj.ContainsKey(last);
                switch (opName)
                {
                    case "add":
                        obj[last] = value?.DeepClone() ?? JValue.CreateNull();
                        return;
                    case "replace":
                        if (!exists) throw new PatchException($"路径不存在: /{string.Join("/", tokens)}");
                        obj[last] = value?.DeepClone() ?? JValue.CreateNull();
                        return;
                    case "remove":
                        if (!exists) throw new PatchException($"路径不存在: /{string.Join("/", tokens)}");
                        obj.Remove(last);
                        return;
                }
            }

            if (parent is JArray arr)
            {
                switch (opName)
                {
                    case "add":
                    {
                        if (last == "-")
                        {
                            arr.Add(value?.DeepClone() ?? JValue.CreateNull());
                            return;
                        }
                        if (!int.TryParse(last, out int idx))
                            throw new PatchException($"非法数组索引: {last}");
                        if (idx < 0 || idx > arr.Count)
                            throw new PatchException($"数组索引越界: {idx}（长度 {arr.Count}）");
                        arr.Insert(idx, value?.DeepClone() ?? JValue.CreateNull());
                        return;
                    }
                    case "replace":
                    {
                        if (!int.TryParse(last, out int idx) || idx < 0 || idx >= arr.Count)
                            throw new PatchException($"数组索引越界: {last}（长度 {arr.Count}）");
                        arr[idx] = value?.DeepClone() ?? JValue.CreateNull();
                        return;
                    }
                    case "remove":
                    {
                        if (!int.TryParse(last, out int idx) || idx < 0 || idx >= arr.Count)
                            throw new PatchException($"数组索引越界: {last}（长度 {arr.Count}）");
                        arr.RemoveAt(idx);
                        return;
                    }
                }
            }

            throw new PatchException($"父节点既非对象也非数组: /{string.Join("/", tokens)}");
        }

        /// <summary>按 token 下钻一层；add 模式下中间路径缺失时创建对象/数组（RFC 6902 add 语义）。</summary>
        private static JToken Descend(JToken parent, string token, bool createIfMissing)
        {
            if (parent is JObject obj)
            {
                if (obj.TryGetValue(token, out var child)) return child;
                if (createIfMissing)
                {
                    var created = new JObject();
                    obj[token] = created;
                    return created;
                }
                throw new PatchException($"路径不存在: /{token}");
            }
            if (parent is JArray arr)
            {
                if (!int.TryParse(token, out int idx) || idx < 0 || idx >= arr.Count)
                    throw new PatchException($"数组索引越界: {token}（长度 {arr.Count}）");
                return arr[idx];
            }
            throw new PatchException($"无法下钻到: /{token}");
        }
    }

    /// <summary>patch 应用失败（HTTP 400）</summary>
    public class PatchException : Exception
    {
        public PatchException(string message) : base(message) { }
    }
}
