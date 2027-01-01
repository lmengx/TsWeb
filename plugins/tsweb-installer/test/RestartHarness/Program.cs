using System.Text.Json;
using TSWebInstaller;
if (!OperatingSystem.IsLinux()) throw new PlatformNotSupportedException("Linux subprocess restart test only");
var directory = Path.GetFullPath(args[0]);
InstallerFiles.WritePrivate(Path.Combine(directory, "before.json"), JsonSerializer.Serialize(new { pid = Environment.ProcessId, directory = Environment.CurrentDirectory, marker = Environment.GetEnvironmentVariable("TSWEB_RESTART_TEST") }));
var plan = new RestartPlan();
plan.Arm(new LaunchPlan(args[1], new[] { Path.Combine(directory, "after.mjs") }, Environment.CurrentDirectory, Environment.ProcessId), new Installation(directory, args[1], 1, 2, "", ""));
plan.Commit();
Environment.Exit(0);
