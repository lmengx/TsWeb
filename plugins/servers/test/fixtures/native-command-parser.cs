using TShockAPI;
using TShockAPI.Hooks;
using System.Runtime.CompilerServices;

// Execute the real matching TShock parser; stop at its public command hook.
// This probes parsing without initializing a world or executing live commands.
var property = typeof(TShock).GetProperty("Config")!;
var config = Activator.CreateInstance(property.PropertyType)!;
property.SetValue(null, config);
var settings = property.PropertyType.GetField("Settings");
if (settings != null && settings.GetValue(config) == null)
    settings.SetValue(config, Activator.CreateInstance(settings.FieldType));
var seen = new List<string>();
PlayerHooks.PlayerCommand += args => { seen.Add(args.CommandName); args.Handled = true; };
var player = (TSRestPlayer)RuntimeHelpers.GetUninitializedObject(typeof(TSRestPlayer));
Commands.HandleCommand(player, "help");
Commands.HandleCommand(player, "/help");
Commands.HandleCommand(player, ".help");
if (string.Join(",", seen) != "elp,help,help") throw new Exception(string.Join(",", seen));
Console.WriteLine("Actual TShock native parser: help -> elp; /help -> help; .help -> help");
