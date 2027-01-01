using Terraria.ID;

namespace TShockData;

internal sealed record ExtractinatorRule(int ItemId, IReadOnlyDictionary<int, long> Outputs);

internal static class ItemBalanceExtractinatorCatalog
{
    private static readonly IReadOnlyDictionary<int, int> ChlorophyteTrades = new Dictionary<int, int>
    {
        [12] = 699, [699] = 12, [11] = 700, [700] = 11, [14] = 701, [701] = 14,
        [13] = 702, [702] = 13, [56] = 880, [880] = 56, [364] = 1104, [1104] = 364,
        [365] = 1105, [1105] = 365, [366] = 1106, [1106] = 366,
        [134] = 137, [137] = 139, [139] = 134, [20] = 703, [703] = 20,
        [22] = 704, [704] = 22, [21] = 705, [705] = 21, [19] = 706, [706] = 19,
        [57] = 1257, [1257] = 57, [381] = 1184, [1184] = 381,
        [382] = 1191, [1191] = 382, [391] = 1198, [1198] = 391,
        [86] = 1329, [1329] = 86, [61] = 3, [836] = 3, [409] = 3,
        [370] = 169, [1246] = 169, [408] = 169, [833] = 664, [835] = 664, [834] = 664,
        [3276] = 3271, [3277] = 3271, [3339] = 3271,
        [3274] = 3272, [3275] = 3272, [3338] = 3272
    };
    private static readonly IReadOnlyDictionary<int, long> Coins = new Dictionary<int, long>
    {
        // All denominations are normalized to copper for range checks.
        [71] = 11000000
    };
    private static readonly IReadOnlyDictionary<int, long> Gems = new Dictionary<int, long>
    {
        [181] = 16, [180] = 16, [177] = 16, [179] = 16, [178] = 16, [182] = 16
    };
    private static readonly IReadOnlyDictionary<int, long> HardmodeOreOutputs = new Dictionary<int, long>
    {
        [364] = 16, [1104] = 16, [365] = 16, [1105] = 16, [366] = 16, [1106] = 16
    };
    private static readonly IReadOnlyDictionary<int, long> ModeZero = Merge(Coins, Gems,
        new Dictionary<int, long> { [1242] = 1, [999] = 16 }, EarlyOreOutputs(16), HardmodeOreOutputs);
    private static readonly IReadOnlyDictionary<int, long> ModeOne = Merge(ModeZero,
        new Dictionary<int, long> { [3380] = 7, [999] = 16 });
    private static readonly IReadOnlyDictionary<int, long> ModeThree = Merge(
        new Dictionary<int, long>
        {
            [4349] = 1, [4350] = 1, [4351] = 1, [4352] = 1, [4353] = 1,
            [4354] = 1, [4389] = 1, [4377] = 1, [5127] = 1, [4378] = 1
        });
    private static readonly IReadOnlyDictionary<int, long> ModeFour = new Dictionary<int, long>
    {
        [2] = 1, [62] = 1, [195] = 1, [194] = 1
    };
    private static readonly IReadOnlyDictionary<int, long> ModeTwo = new Dictionary<int, long>
    {
        [2674] = 1, [2006] = 1, [2002] = 1, [2675] = 1
    };

    private static readonly IReadOnlyList<ExtractinatorRule> ModeRules = Read();
    internal static bool AllowsDrop(int inputType, int outputType, int stack, bool chlorophyteMachine, bool hardMode = false)
    {
        if (stack <= 0) return false;
        if (chlorophyteMachine && ChlorophyteTrades.TryGetValue(inputType, out var tradedType))
            return outputType == tradedType && stack == 1;
        var rule = ModeRules.FirstOrDefault(candidate => candidate.ItemId == inputType);
        if (rule == null) return false;
        if (HardmodeOreOutputs.ContainsKey(outputType) && (!chlorophyteMachine || !hardMode)) return false;
        if (!chlorophyteMachine && ItemID.Sets.ExtractinatorMode[inputType] == 3
            && outputType is 4354 or 4389 or 4377 or 5127 or 4378) return false;
        int normalizedType = outputType switch { 72 or 73 or 74 => 71, _ => outputType };
        return rule.Outputs.TryGetValue(normalizedType, out long maximum)
            && stack <= (outputType switch { 71 or 72 or 73 => 100L, 74 => 11L, _ => maximum });
    }

    private static IReadOnlyList<ExtractinatorRule> Read()
    {
        var outputsByMode = new Dictionary<int, IReadOnlyDictionary<int, long>>
        {
            [0] = ModeZero, [1] = ModeOne, [2] = ModeTwo, [3] = ModeThree,
            [4] = ModeFour, [5] = new Dictionary<int, long> { [1125] = 1 },
            [6] = new Dictionary<int, long> { [169] = 1 }
        };
        return ItemID.Sets.ExtractinatorMode
            .Select((mode, itemId) => (mode, itemId))
            .Where(entry => outputsByMode.ContainsKey(entry.mode))
            .Select(entry => new ExtractinatorRule(entry.itemId, outputsByMode[entry.mode]))
            .ToArray();
    }

    private static IReadOnlyDictionary<int, long> EarlyOreOutputs(long quantity) => new Dictionary<int, long>
    {
        [12] = quantity, [11] = quantity, [14] = quantity, [13] = quantity,
        [699] = quantity, [700] = quantity, [701] = quantity, [702] = quantity
    };

    private static IReadOnlyDictionary<int, long> Merge(params IReadOnlyDictionary<int, long>[] groups) => groups
        .SelectMany(group => group)
        .GroupBy(pair => pair.Key)
        .ToDictionary(group => group.Key, group => group.Max(pair => pair.Value));
}
