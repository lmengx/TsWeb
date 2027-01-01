using System.Security.Cryptography;
using System.Text;

namespace TsWebDimensions;

internal static class DimensionUuids
{
    // Match TerrariaApi.Server's exact wire-byte hash, including GUID casing.
    internal static string Account(string value) => value.Length == 36 && Guid.TryParseExact(value, "D", out _)
        ? Convert.ToHexString(SHA512.HashData(Encoding.UTF8.GetBytes(value))) : value;
}
