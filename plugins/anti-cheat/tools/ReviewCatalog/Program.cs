using Terraria;
using Terraria.ID;
using TShockData;
using System.Text.Json;

// Run offline against the same game API as AntiCheat. Never initialize Terraria on a report thread.
Terraria.Program.SavePath = AppContext.BaseDirectory;
Main.netMode = 2;
Main.player = Enumerable.Range(0, 256).Select(i => new Player { whoAmI = i }).ToArray();
Lang.InitializeLegacyLocalization();
Recipe.SetupRecipeGroups();
Main.recipe = Enumerable.Range(0, Recipe.maxRecipes).Select(_ => new Recipe()).ToArray();
for (int id = 1; id < ItemID.Count; id++) ContentSamples.ItemsByType[id] = new Item(id);
Recipe.SetupRecipes();
var recipes = Main.recipe.Take(Recipe.numRecipes)
    .Where(r => r.createItem.maxStack > 1 && r.createItem.type is not (>= 71 and <= 74))
    .Select(r => new {
        item = r.createItem.type, count = r.createItem.stack,
        needs = r.requiredItemQuickLookup.Where(a => a.stack > 0).Select(a =>
            new[] { a.stack }.Concat(a.IsRecipeGroup ? a.RecipeGroup.ValidItems.Order() : [a.itemIdOrRecipeGroup]).ToArray()).ToArray()
    }).Where(r => r.needs.Length > 0).ToArray();
var shops = Enumerable.Range(1, NPCID.Count - 1).Where(n => n != 368 && ItemBalanceShops.IsVendor(n))
    .ToDictionary(n => n, n => ContentSamples.ItemsByType.Values
        .Where(i => i.type > 0 && i.value > 0 && i.maxStack > 1 && ItemBalanceShops.Sells(n, i.type))
        .ToDictionary(i => i.type, i => i.value));
File.WriteAllText(args.Single(), JsonSerializer.Serialize(new { recipes, shops }) + "\n");
Console.WriteLine($"{recipes.Length} recipes, {shops.Count} NPCs");
