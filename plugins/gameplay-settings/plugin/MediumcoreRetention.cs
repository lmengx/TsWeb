using System.Security.Cryptography;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Terraria;

namespace TsWebGameplay;

public sealed record KeepRange(
    [property: JsonProperty("range", Required = Required.Always)] int Range = 0,
    [property: JsonProperty("keep", Required = Required.Always)] int Keep = 0)
{
    public void Validate(int maximum)
    {
        if (Range < 0 || Range > maximum || Keep < 0 || Keep > Range)
            throw new GameplayException(400, $"保留范围须为 0–{maximum}，随机保留格数须为 0–范围格数");
    }
}
[JsonConverter(typeof(MediumcoreDropRulesConverter))]
public sealed record MediumcoreDropRules
{
    [JsonProperty("enabled", Required = Required.Always)] public bool Enabled { get; init; }
    [JsonProperty("inventory", Required = Required.Always)] public KeepRange Inventory { get; init; } = new(1, 1);
    [JsonProperty("equipment", Required = Required.Always)] public KeepRange Equipment { get; init; } = new();
    public void Validate()
    {
        if (Inventory == null || Equipment == null) throw new GameplayException(400, "中核保留规则不完整");
        Inventory.Validate(50); Equipment.Validate(10);
    }
}

// Only the current retention configuration is accepted.
public sealed class MediumcoreDropRulesConverter : JsonConverter<MediumcoreDropRules>
{
    public override bool CanWrite => false;
    public override void WriteJson(JsonWriter writer, MediumcoreDropRules? value, JsonSerializer serializer) => throw new NotSupportedException();
    public override MediumcoreDropRules ReadJson(JsonReader reader, Type objectType, MediumcoreDropRules? existingValue, bool hasExistingValue, JsonSerializer serializer)
    {
        var json = JObject.Load(reader);
        KeepRange Read(string key, string count, int maximum)
        {
            if (json[key] is not JObject pair || pair.Count != 2 || pair["range"]?.Type != JTokenType.Integer || pair[count]?.Type != JTokenType.Integer)
                throw new JsonSerializationException("中核保留规则须为完整整数");
            int range = pair["range"]!.ToObject<int>(), number = pair[count]!.ToObject<int>();
            var rule = new KeepRange(range, number); rule.Validate(maximum); return rule;
        }
        if (json.Count != 3 || json["enabled"]?.Type != JTokenType.Boolean)
            throw new JsonSerializationException("中核保留规则不完整");
        return new() { Enabled = json["enabled"]!.Value<bool>(), Inventory = Read("inventory", "keep", 50), Equipment = Read("equipment", "keep", 10) };
    }
}

internal static class MediumcoreRetention
{
    // The first ten armor slots are functional armor/accessories; later slots are vanity.
    // Terraria's client clears slots but only the server creates dropped items.
    internal static void Drop(Player player, MediumcoreDropRules rules, Action original)
    {
        if (!rules.Enabled) { original(); return; }
        var held = new List<(Item[] Items, int Index, Item Item)>();
        void Hold(Item[] items, KeepRange rule)
        {
            var candidates = Enumerable.Range(0, Math.Min(rule.Range, items.Length))
                .Where(i => !items[i].IsAir).ToArray();
            int kept = Math.Min(rule.Keep, candidates.Length);
            // Partial Fisher–Yates: choose occupied slots without replacement.
            for (int i = 0; i < kept; i++)
            {
                int j = RandomNumberGenerator.GetInt32(i, candidates.Length);
                (candidates[i], candidates[j]) = (candidates[j], candidates[i]);
                int index = candidates[i]; held.Add((items, index, items[index])); items[index] = new Item();
            }
        }
        try
        {
            Hold(player.inventory, rules.Inventory);
            Hold(player.armor, rules.Equipment);
            original();
        }
        finally
        {
            foreach (var slot in held) slot.Items[slot.Index] = slot.Item;
        }
    }
}
