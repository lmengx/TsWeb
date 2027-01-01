using System.Collections.Specialized;
using Newtonsoft.Json.Linq;
using Rests;
using TsWebStatusPanel;

internal class Program {
 static void Check(bool value, string message) { if (!value) throw new Exception(message); }
 static RestRequestArgs Request(int version, string text = "test") => new() { Parameters = new() {
   ["version"] = version.ToString(), ["enabled"] = "true", ["spacerWidth"] = "60", ["logLevel"] = "INFO",
   ["panels"] = new JObject { ["default"] = new JArray(new JObject { ["typeName"]="DynamicText", ["text"]=text, ["updateInterval"]=60 }) }.ToString(),
   ["panelSpacers"] = "{}", ["allOnlineCount"] = "12"
 } };
 static RestObject Snapshot(int version, string text = "test") => (RestObject)StatusPanelEndpoints.Snapshot(Request(version, text));
 static void Main(string[] args) {
   TShockAPI.TShock.SavePath = args[0]; Directory.CreateDirectory(args[0]);
   var initial = Snapshot(1085);
   Check(initial.Status=="200" && (bool)initial["applied"], "successful snapshot must not collide with RestObject.status");
   Check(initial["runtime"] is JObject, "runtime has its own field");
   var bytes = File.ReadAllBytes(StatusPanelConfigStore.FilePath);
   var rebuilds = StatusPanelRenderer.Rebuilds;
   var logs = PanelLog.InfoCount;
   for(int i=0;i<10;i++) {
     var stale=Snapshot(7);
     Check(stale.Status=="200" && (bool)stale["stale"] && !(bool)stale["applied"], "stale snapshot returns clean rejection");
     Check(stale["runtime"] is JObject, "stale response preserves runtime");
     var repeat=Snapshot(1085);
     Check(repeat.Status=="200" && (bool)repeat["applied"], "same version/content is idempotent");
   }
   Check(PanelLog.ErrorCount==0 && PanelLog.WarnCount==0, "stale and repeated snapshots must not flood warnings/errors");
   Check(PanelLog.InfoCount==logs && StatusPanelRenderer.Rebuilds==rebuilds, "idempotent snapshot must not log application or rebuild");
   Check(File.ReadAllBytes(StatusPanelConfigStore.FilePath).SequenceEqual(bytes), "duplicate does not rewrite file");
   var conflict=Snapshot(1085,"different");
   Check(conflict.Status=="409", "same version with different contents is rejected");
   Check(StatusPanelConfigStore.Current.Config.Panels!["default"][0]["text"]!.ToString()=="test", "conflict does not mutate config");
   StatusPanelConfigStore.Load();
   Check(StatusPanelConfigStore.Current.Version==1085,"restart preserves version");
   Check(Snapshot(1086,"new").Status=="200","next revision applies after restart");
   Parallel.ForEach(Enumerable.Range(1087,24).Reverse(), n => Snapshot(n,"parallel-"+n));
   Check(StatusPanelConfigStore.Current.Version==1110, "concurrent requests cannot roll back latest version");
   Check(StatusPanelConfigStore.Current.Config.Panels!["default"][0]["text"]!.ToString()=="parallel-1110", "latest version matches latest content");
   // 旧磁盘文件里的字符串间隔、缺失字段及扩展字段必须稳定往返。
   var legacy=JObject.Parse(File.ReadAllText(StatusPanelConfigStore.FilePath));
   var legacyRow=legacy["panels"]!["default"]![0]!;
   legacyRow["updateInterval"]="60";
   legacyRow["pluginName"]=JValue.CreateNull();
   legacyRow["enabled"]="true";
   legacyRow["overrideInterval"]=false;
   legacyRow["metadata"]=new JObject { ["owner"]="custom", ["nested"]=new JObject { ["keep"]=true } };
   File.WriteAllText(StatusPanelConfigStore.FilePath,legacy.ToString());
   StatusPanelConfigStore.Load();
   var readback=(RestObject)StatusPanelEndpoints.Config(new RestRequestArgs());
   var wirePanels=JObject.FromObject(readback["panels"]);
   Check(wirePanels["default"]![0]!["updateInterval"]!.Type==JTokenType.Integer,"old string interval normalizes to integer");
   Check(wirePanels["default"]![0]!["enabled"]!.Type==JTokenType.String,"optional metadata must keep its type");
   Check(wirePanels["default"]![0]!["pluginName"]!.Type==JTokenType.Null,"null metadata must round trip");
   var replay=Request(1110,"parallel-1110");
   replay.Parameters["panels"]=wirePanels.ToString();
   bytes=File.ReadAllBytes(StatusPanelConfigStore.FilePath);
   rebuilds=StatusPanelRenderer.Rebuilds;
   logs=PanelLog.InfoCount;
   for(int i=0;i<3;i++) {
     var repeated=(RestObject)StatusPanelEndpoints.Snapshot(replay);
     Check(repeated.Status=="200" && (bool)repeated["applied"],"normalized legacy replay must not get stuck on 409");
   }
   Check(File.ReadAllBytes(StatusPanelConfigStore.FilePath).SequenceEqual(bytes),"normalized legacy replay must not rewrite disk");
   Check(StatusPanelRenderer.Rebuilds==rebuilds && PanelLog.InfoCount==logs,"normalized replay must remain idempotent");
   wirePanels["default"]![0]!["metadata"]!["owner"]="changed";
   replay.Parameters["panels"]=wirePanels.ToString();
   Check(((RestObject)StatusPanelEndpoints.Snapshot(replay)).Status=="409","changed metadata is a real same-version conflict");
   var cases=JArray.Parse(File.ReadAllText(Path.Combine(args[0],"normalization-cases.json")));
   foreach(var item in cases) {
     var normalized=StatusPanelConfigStore.Sanitize(item["input"]!.ToObject<StatusPanelConfig>());
     var actual=JObject.FromObject(normalized);
     actual.Remove("statusTextSettings");
     Check(JToken.DeepEquals(actual,item["expected"]),"C# and host must normalize rows equally: "+item["name"]);
   }
   Console.WriteLine("snapshot runtime checks passed");
 }
}
namespace Rests { public class RestRequestArgs { public NameValueCollection Parameters { get; set; } = new(); } }
namespace TShockAPI { public static class TShock { public static string SavePath = ""; } }
namespace TsWebStatusPanel {
 public static class StatusPanelRenderer {
   public static int AllOnlineTotal = -1, Rebuilds;
   public static string AllOnlineUpdatedAt => "";
   public static int LocalOnlineCount() => 0;
   public static void RebuildCaches() { Rebuilds++; }
   public static object Status() => new { enabled=StatusPanelConfigStore.Current.Config.Enabled, allOnlineCount=AllOnlineTotal };
 }
 public static class StatusPanelPlaceholders { public static string AllOnlineDisplay(int value) => value.ToString(); }
 public static class PanelLog {
   public static int Level, ErrorCount, WarnCount, InfoCount;
   public static string Normalize(string value) => new[]{"NONE","ERROR","WARNING","INFO","DEBUG"}.Contains(value?.ToUpperInvariant()) ? value.ToUpperInvariant() : "INFO";
   public static int Parse(string value) => 0;
   public static void Error(string text) { ErrorCount++; }
   public static void Warn(string text) { WarnCount++; }
   public static void WarnThrottled(string key, string text, int interval) { WarnCount++; }
   public static void Info(string text) { InfoCount++; }
   public static void Debug(string text) { }
 }
}
