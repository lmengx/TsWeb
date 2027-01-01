using System.Text.Json;

namespace TrafficForward;

// TShock serializes REST objects with Newtonsoft's default (case-preserving)
// resolver. Normalize every nested key first; System.Text.Json options on a
// local test host do not affect TShock's serializer.
public static class RestWire
{
    public static Dictionary<string, object?> Normalize(object value) => (Dictionary<string, object?>)Convert(JsonSerializer.SerializeToElement(value, RouterStore.Json))!;
    private static object? Convert(JsonElement value) => value.ValueKind switch {
        JsonValueKind.Object => value.EnumerateObject().ToDictionary(p => p.Name, p => Convert(p.Value)),
        JsonValueKind.Array => value.EnumerateArray().Select(Convert).ToArray(),
        JsonValueKind.String => value.GetString(),
        JsonValueKind.Number => value.TryGetInt64(out var integer) ? (object)integer : value.GetDouble(),
        JsonValueKind.True => true,
        JsonValueKind.False => false,
        _ => null,
    };
}
