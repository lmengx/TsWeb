using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

// Static, conservative per-item upper bounds; never run random loot simulations.
// Input must be Player/ItemID/NPC decompiled from the SAME vanilla server assembly.
// Unknown expressions affecting item IDs or quantities fail extraction, not whitelist.
if (args.Length != 5) throw new ArgumentException("Player.cs ItemID.cs NPC.cs OTAPI.dll output.json");
var playerText = File.ReadAllText(args[0]);
var itemText = File.ReadAllText(args[1]);
var npcText = File.ReadAllText(args[2]);
var methods = CSharpSyntaxTree.ParseText(playerText).GetRoot().DescendantNodes().OfType<MethodDeclarationSyntax>()
    .Where(m => m.Identifier.Text.StartsWith("Open") || m.Identifier.Text == "TryGettingDevArmor")
    .GroupBy(m => m.Identifier.Text).ToDictionary(g => g.Key, g => g.First());
int[] Set(string name) => Regex.Match(itemText, @"bool\[\] " + name + @" = Factory.CreateBoolSet\(([^)]*)\)").Groups[1].Value
    .Split(',', StringSplitOptions.RemoveEmptyEntries).Select(int.Parse).ToArray();
var bags = Set("OpenableBag");
if (bags.Length == 0) throw new Exception("Missing OpenableBag set");
var bosses = Set("BossBag").ToHashSet();
var crates = Set("IsFishingCrate").ToHashSet();
var hardCrates = Set("IsFishingCrateHardmode").ToHashSet();
var engine = new Extractor(methods, hardCrates);
var catalog = new List<object>();
foreach (int bag in bags.Order())
{
    string method = bosses.Contains(bag) ? "OpenBossBag" : crates.Contains(bag) ? "OpenFishingCrate" : bag switch {
        3093 => "OpenHerbBag", 4345 => "OpenCanofWorms", 4410 => "OpenOyster", 1774 => "OpenGoodieBag",
        6142 => "OpenChilletEgg", 3085 => "OpenLockBox", 4879 => "OpenShadowLockbox", 1869 => "OpenPresent",
        599 or 600 or 601 => "OpenLegacyPresent", _ => throw new Exception($"Unmapped container {bag}") };
    var result = engine.Run(method, bag);
    if (bosses.Contains(bag))
    {
        // The boss bag coin loop splits one randomized NPC value into denominations.
        // Normalize its TOTAL upper bound to copper, rather than allowing each coin
        // denomination independently. 1.4.5.8 EnemyMoneyDropMultiplier reaches
        // 3.5x at Legendary (expert/master are 2.5x).
        var body = methods[method].Body!.ToString();
        var assignment = Regex.Match(body, @"if \(type == " + bag + @"\)\s*\{\s*num\d+ = (\d+);");
        if (!assignment.Success) throw new Exception($"NPC mapping missing for {bag}");
        int npc = int.Parse(assignment.Groups[1].Value);
        var npcRoot = CSharpSyntaxTree.ParseText(npcText).GetRoot();
        var candidates = npcRoot.DescendantNodes().OfType<IfStatementSyntax>()
            .Where(n => n.Condition.ToString() == $"type == {npc}")
            .SelectMany(n => n.Statement.DescendantNodes().OfType<AssignmentExpressionSyntax>())
            .Where(n => n.Left.ToString() == "value")
            .Select(n => n.Right switch {
                LiteralExpressionSyntax literal => Convert.ToDouble(literal.Token.Value),
                InvocationExpressionSyntax buy when buy.Expression.ToString() == "Item.buyPrice" => buy.ArgumentList.Arguments
                    .Select((argument, index) => Convert.ToDouble(((LiteralExpressionSyntax)argument.Expression).Token.Value) * new[] { 1000000, 10000, 100, 1 }[index]).Sum(),
                _ => throw new Exception($"Unknown NPC {npc} value: {n.Right}") }).ToArray();
        if (candidates.Length == 0) throw new Exception($"NPC value missing for {npc}");
        // All independent coin bonuses at their maximum, including expert/master
        // scaling. Leave a unit for floating point rounding during splitting.
        long coins = (long)Math.Ceiling(candidates.Max() * 3.5 * 1.2 * 1.1 * 1.2 * 1.3 * 1.4) + 1;
        result[71] = coins;
    }
    // Herb bags make at most five rolls of at most eight; repeated herb is legal.
    // Every other rule is extracted from control flow and expression bounds.
    if (result.Count == 0) throw new Exception($"Empty container {bag}");
    catalog.Add(new { itemId = bag, method, requiredItemId = bag == 3085 ? 327 : 0,
        requiredStack = bag == 3085 ? 1 : 0, heldItemId = bag == 4879 ? 329 : 0,
        outputs = result.OrderBy(p => p.Key).ToDictionary(p => p.Key, p => p.Value) });
}
string Hash(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
var document = new { schema = 1, gameVersion = "1.4.5.8", assemblySha256 = Hash(File.ReadAllBytes(args[3])),
    interpretation = "Conservative per-output maxima across random branches, world seeds and difficulties; not a proof of one exact roll combination.",
    sourceMethods = methods.Where(m => catalog.Count > 0 && (m.Key.StartsWith("Open") && m.Key != "OpenInventory" || m.Key == "TryGettingDevArmor"))
        .Where(m => m.Value.Body != null && m.Value.Body.ToString().Contains("QuickSpawnItem"))
        .ToDictionary(m => m.Key, m => Hash(Encoding.UTF8.GetBytes(m.Value.ToString()))),
    containers = catalog };
File.WriteAllText(args[4], JsonSerializer.Serialize(document, new JsonSerializerOptions { WriteIndented = true }) + "\n");
Console.WriteLine($"Extracted {catalog.Count} containers -> {args[4]}");

sealed class State
{
    public Dictionary<string, HashSet<long>?> Vars = new();
    public Dictionary<int, long> Drops = new();
    public Dictionary<int, long> Finished = new();
    public bool Alive = true;
    public State Copy() => new() { Vars = Vars.ToDictionary(p => p.Key, p => p.Value == null ? null : new HashSet<long>(p.Value)), Drops = new(Drops), Finished = new(Finished), Alive = Alive };
    public static Dictionary<int, long> Maximum(Dictionary<int, long> a, Dictionary<int, long> b) => a.Keys.Union(b.Keys)
        .ToDictionary(k => k, k => Math.Max(a.GetValueOrDefault(k), b.GetValueOrDefault(k)));
    public static State Join(State a, State b) => new() {
        Vars = !a.Alive ? b.Vars : !b.Alive ? a.Vars : a.Vars.Keys.Union(b.Vars.Keys).ToDictionary(k => k, k => Extractor.Union(a.Vars.GetValueOrDefault(k), b.Vars.GetValueOrDefault(k))),
        Drops = Maximum(a.Drops, b.Drops), Finished = Maximum(a.Finished, b.Finished), Alive = a.Alive || b.Alive };
}

sealed class Extractor(Dictionary<string, MethodDeclarationSyntax> methods, HashSet<int> hardCrates)
{
    public static HashSet<long> V(params long[] n) => n.ToHashSet();
    public static HashSet<long>? Union(HashSet<long>? a, HashSet<long>? b) => a == null || b == null ? null : a.Union(b).ToHashSet();
    static bool May(HashSet<long>? value, bool yes) => value == null || value.Contains(yes ? 1 : 0);
    public Dictionary<int, long> Run(string name, int bag)
    {
        var s = new State();
        s.Vars[methods[name].ParameterList.Parameters[0].Identifier.Text] = V(bag);
        // The tail of OpenBossBag is the NPC-value coin splitter, handled above.
        foreach (var node in methods[name].Body!.Statements)
        {
            if (name == "OpenBossBag" && node is LocalDeclarationStatementSyntax l && l.Declaration.Variables.Any(v => v.Initializer?.Value.ToString() == "-1")) break;
            Exec(node, s);
        }
        return State.Maximum(s.Drops, s.Finished);
    }

    HashSet<long>? Eval(ExpressionSyntax? expression, State s)
    {
        if (expression == null) return null;
        switch (expression)
        {
            case LiteralExpressionSyntax l:
                return l.Token.Value is bool boolean ? V(boolean ? 1 : 0) : l.Token.Value is int or short or byte or long ? V(Convert.ToInt64(l.Token.Value)) : null;
            case IdentifierNameSyntax id: return s.Vars.GetValueOrDefault(id.Identifier.Text);
            case ParenthesizedExpressionSyntax p: return Eval(p.Expression, s);
            case CastExpressionSyntax c: return Eval(c.Expression, s);
            case PrefixUnaryExpressionSyntax p:
                var operand = Eval(p.Operand, s);
                return operand == null ? null : operand.Select(v => p.OperatorToken.Text switch { "!" => v == 0 ? 1L : 0L, "-" => -v, "+" => v, _ => throw new Exception(p.ToString()) }).ToHashSet();
            case ConditionalExpressionSyntax c:
                var condition = Eval(c.Condition, s);
                if (!May(condition, false)) return Eval(c.WhenTrue, s);
                if (!May(condition, true)) return Eval(c.WhenFalse, s);
                return Union(Eval(c.WhenTrue, s), Eval(c.WhenFalse, s));
            case BinaryExpressionSyntax b:
                var a = Eval(b.Left, s); var z = Eval(b.Right, s); string op = b.OperatorToken.Text;
                if (op is "&&" or "||" or "&" or "|")
                {
                    a ??= V(0, 1); z ??= V(0, 1);
                    return a.SelectMany(x => z.Select(y => op is "&&" or "&" ? (x != 0 && y != 0 ? 1L : 0L) : (x != 0 || y != 0 ? 1L : 0L))).ToHashSet();
                }
                if (a == null || z == null) return null;
                return a.SelectMany(x => z.Select(y => op switch {
                    "+" => x + y, "-" => x - y, "*" => x * y, "/" => y == 0 ? throw new Exception("zero divisor") : x / y,
                    "==" => x == y ? 1L : 0L, "!=" => x != y ? 1L : 0L, "<" => x < y ? 1L : 0L, ">" => x > y ? 1L : 0L,
                    "<=" => x <= y ? 1L : 0L, ">=" => x >= y ? 1L : 0L, _ => throw new Exception(b.ToString()) })).ToHashSet();
            case MemberAccessExpressionSyntax m:
                if (m.Name.Identifier.Text == "Count" && Eval(m.Expression, s) is { } list) return V(list.Count);
                return null;
            case ElementAccessExpressionSyntax e:
                if (e.Expression.ToString() == "ItemID.Sets.IsFishingCrateHardmode")
                {
                    var ids = Eval(e.ArgumentList.Arguments[0].Expression, s);
                    return ids?.Select(i => hardCrates.Contains((int)i) ? 1L : 0L).ToHashSet();
                }
                return Eval(e.Expression, s); // array/list contains possible item IDs
            case ObjectCreationExpressionSyntax o when o.Initializer != null: return Values(o.Initializer.Expressions, s);
            case ArrayCreationExpressionSyntax ar when ar.Initializer != null: return Values(ar.Initializer.Expressions, s);
            case ImplicitArrayCreationExpressionSyntax ar: return Values(ar.Initializer.Expressions, s);
            case SwitchExpressionSyntax sw:
                return Values(sw.Arms.Select(arm => arm.Expression), s);
            case InvocationExpressionSyntax call:
                string name = call.Expression.ToString();
                var arguments = call.ArgumentList.Arguments.Select(arg => Eval(arg.Expression, s)).ToArray();
                if (name.EndsWith(".Next"))
                {
                    long min = arguments.Length == 1 ? 0 : arguments[0]?.Min() ?? throw new Exception(call.ToString());
                    long max = arguments[^1]?.Max() ?? throw new Exception(call.ToString());
                    if (max - min > 10000 || max <= min) throw new Exception(call.ToString());
                    return Enumerable.Range((int)min, (int)(max - min)).Select(i => (long)i).ToHashSet();
                }
                if (name.EndsWith(".NextFromList")) return Values(call.ArgumentList.Arguments.Select(a => a.Expression), s);
                if (name == "Utils.SelectRandom") return Values(call.ArgumentList.Arguments.Skip(1).Select(a => a.Expression), s);
                return null;
            default: return null;
        }
    }

    HashSet<long>? Values(IEnumerable<ExpressionSyntax> expressions, State s)
    {
        var values = new HashSet<long>();
        foreach (var expression in expressions) { var v = Eval(expression, s); if (v == null) return null; values.UnionWith(v); }
        return values;
    }

    void Narrow(ExpressionSyntax expression, bool yes, State s)
    {
        if (expression is BinaryExpressionSyntax b && b.Left is IdentifierNameSyntax id && b.OperatorToken.Text is "==" or "!="
            && Eval(b.Right, s) is { Count: 1 } value && s.Vars.GetValueOrDefault(id.Identifier.Text) is { } existing)
            s.Vars[id.Identifier.Text] = existing.Where(x => (x == value.Single()) == (yes == (b.OperatorToken.Text == "=="))).ToHashSet();
    }

    void Exec(StatementSyntax node, State s)
    {
        if (!s.Alive) return;
        switch (node)
        {
            case BlockSyntax block: foreach (var child in block.Statements) Exec(child, s); break;
            case LocalDeclarationStatementSyntax l:
                foreach (var variable in l.Declaration.Variables) s.Vars[variable.Identifier.Text] = Eval(variable.Initializer?.Value, s);
                break;
            case ExpressionStatementSyntax e: Expression(e.Expression, s); break;
            case IfStatementSyntax i:
                var test = Eval(i.Condition, s);
                var branches = new List<State>();
                if (May(test, true)) { var branch = s.Copy(); Narrow(i.Condition, true, branch); Exec(i.Statement, branch); branches.Add(branch); }
                if (May(test, false)) { var branch = s.Copy(); Narrow(i.Condition, false, branch); if (i.Else != null) Exec(i.Else.Statement, branch); branches.Add(branch); }
                var joined = branches.Aggregate(State.Join); s.Vars = joined.Vars; s.Drops = joined.Drops; s.Finished = joined.Finished; s.Alive = joined.Alive;
                break;
            case SwitchStatementSyntax sw:
                var possibilities = Eval(sw.Expression, s);
                var states = new List<State>(); var covered = new HashSet<long>(); bool hasDefault = false;
                foreach (var section in sw.Sections)
                {
                    var labels = section.Labels.OfType<CaseSwitchLabelSyntax>().SelectMany(l => Eval(l.Value, s)!).ToHashSet();
                    covered.UnionWith(labels);
                    bool isDefault = section.Labels.Any(l => l is DefaultSwitchLabelSyntax); hasDefault |= isDefault;
                    if (!isDefault && possibilities != null && !possibilities.Overlaps(labels)) continue;
                    var branch = s.Copy();
                    if (sw.Expression is IdentifierNameSyntax name && !isDefault) branch.Vars[name.Identifier.Text] = possibilities == null ? labels : possibilities.Intersect(labels).ToHashSet();
                    foreach (var statement in section.Statements) Exec(statement, branch);
                    states.Add(branch);
                }
                if (!hasDefault && (possibilities == null || possibilities.Except(covered).Any())) states.Add(s.Copy());
                var merged = states.Aggregate(State.Join); s.Vars = merged.Vars; s.Drops = merged.Drops; s.Finished = merged.Finished; s.Alive = merged.Alive;
                break;
            case ForStatementSyntax loop:
                if (loop.Declaration != null) foreach (var v in loop.Declaration.Variables) s.Vars[v.Identifier.Text] = Eval(v.Initializer?.Value, s);
                foreach (var initializer in loop.Initializers) Expression(initializer, s);
                if (!loop.Statement.ToString().Contains("QuickSpawnItem")) break; // random reroll loops do not grant items
                if (loop.Condition is not BinaryExpressionSyntax { Right: var limit, Left: IdentifierNameSyntax counter } || loop.Condition.Kind() != SyntaxKind.LessThanExpression)
                    throw new Exception("Unsupported loot loop: " + loop);
                long iterations = (Eval(limit, s)?.Max() ?? throw new Exception(loop.ToString())) - (s.Vars[counter.Identifier.Text]?.Min() ?? 0);
                if (iterations < 0 || iterations > 100) throw new Exception("Unbounded loot loop");
                var iteration = s.Copy(); s.Vars[counter.Identifier.Text] = V(0, Math.Max(0, iterations - 1));
                Exec(loop.Statement, iteration);
                foreach (var p in iteration.Drops) s.Drops[p.Key] = s.Drops.GetValueOrDefault(p.Key) + (p.Value - s.Drops.GetValueOrDefault(p.Key)) * iterations;
                break;
            case WhileStatementSyntax loop:
                // Crates repeat failed rolls until at least one reward is granted.
                // A successful pass terminates; lockbox while loops execute once.
                if (loop.Statement.ToString().Contains("QuickSpawnItem")) Exec(loop.Statement, s);
                break;
            case ReturnStatementSyntax:
                s.Finished = State.Maximum(s.Finished, s.Drops); s.Drops = new(); s.Alive = false; break;
            case BreakStatementSyntax or ContinueStatementSyntax: break;
            default: throw new Exception("Unsupported loot statement: " + node.Kind());
        }
    }

    void Expression(ExpressionSyntax node, State s)
    {
        if (node is AssignmentExpressionSyntax a)
        {
            string key = a.Left.ToString(); var right = Eval(a.Right, s);
            if (a.IsKind(SyntaxKind.SimpleAssignmentExpression)) s.Vars[key] = right;
            else { var left = s.Vars.GetValueOrDefault(key); s.Vars[key] = left == null || right == null ? null : left.SelectMany(x => right.Select(y => a.OperatorToken.Text switch { "+=" => x + y, "-=" => x - y, _ => throw new Exception(a.ToString()) })).ToHashSet(); }
        }
        else if (node is PostfixUnaryExpressionSyntax p && p.Operand is IdentifierNameSyntax name)
            s.Vars[name.Identifier.Text] = s.Vars.GetValueOrDefault(name.Identifier.Text)?.Select(x => x + (p.OperatorToken.Text == "++" ? 1 : -1)).ToHashSet();
        else if (node is InvocationExpressionSyntax call)
        {
            string called = call.Expression.ToString();
            var arguments = call.ArgumentList.Arguments;
            if (called == "QuickSpawnItem")
            {
                var items = Eval(arguments[1].Expression, s) ?? throw new Exception("Unknown loot identity: " + call);
                var stacks = arguments.Count == 2 ? V(1) : Eval(arguments[2].Expression, s) ?? throw new Exception("Unknown loot stack: " + call);
                if (items.Any(x => x <= 0 || x > 65535) || stacks.Max() > 1000000) throw new Exception("Invalid loot bounds: " + call);
                foreach (long item in items)
                {
                    int id = item is >= 71 and <= 74 ? 71 : (int)item;
                    long quantity = stacks.Max() * (item switch { 72 => 100, 73 => 10000, 74 => 1000000, _ => 1 });
                    s.Drops[id] = s.Drops.GetValueOrDefault(id) + quantity;
                }
            }
            else if (called == "QuickSpawnItem_CostumeSet")
            {
                foreach (var arg in arguments.Skip(1))
                foreach (long item in Eval(arg.Expression, s) ?? throw new Exception(call.ToString()))
                    s.Drops[(int)item] = s.Drops.GetValueOrDefault((int)item) + 1;
            }
            else if (called == "TryGettingDevArmor") Exec(methods[called].Body!, s);
            else if (!called.EndsWith(".RemoveAt")) throw new Exception("Unsupported loot call: " + call);
        }
        else throw new Exception("Unsupported loot expression: " + node);
    }
}
