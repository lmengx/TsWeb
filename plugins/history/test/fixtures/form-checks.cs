using System.Text;
using TsWebHistory;

var payload = "{\"account\":\"玩家 + & = 土块\",\"force\":{}}";
using var body = new MemoryStream(Encoding.UTF8.GetBytes("owner=" + new string('a', 64) + "&actor=local+admin&payload=" + Uri.EscapeDataString(payload)));
body.Position = body.Length;
var form = HistoryForm.Read(body);
if (form["owner"].Length != 64 || form["payload"] != payload || form["actor"] != "local admin" || body.Position != body.Length || !body.CanRead) throw new Exception("POST decoding or stream ownership failed");
void Reject(string input) { using var stream = new MemoryStream(Encoding.UTF8.GetBytes(input)); try { HistoryForm.Read(stream); } catch (ArgumentException) { return; } throw new Exception("Invalid body accepted"); }
Reject("owner=a&owner=b"); Reject("broken"); Reject("owner=" + new string('a', 524288));
Reject(string.Join('&', Enumerable.Range(0, 17).Select(i => $"key{i}=value")));
Console.WriteLine("History POST checks passed");
