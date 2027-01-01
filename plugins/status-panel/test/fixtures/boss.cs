using Terraria.ID;
using TsWebStatusPanel;

const string Prefix = @"[i:1557][c/d7e318:b][c/d8d80e:o][c/ccd600:s][c/bdd300:s][c/c0d900:进][c/d3ff00:度]\:";
const string Icon = "[i:{CurrentBossSpawnItemId}]";
const string Template = Prefix + "[c/ecbf11:{CurrentBossName}]" + Icon;

static void Check(string expected, string actual)
{
    if (expected != actual) throw new Exception($"Expected {expected}, got {actual}");
}

static string Render(string line, Func<int, int> kills) =>
    StatusPanelPlaceholders.Interpolate(line, null!, 0, kills);

Check(Prefix + "[c/ecbf11:尚未击败]", Render(Template, _ => 0));
Check("0", Render("{CurrentBossSpawnItemId}", _ => 0));
Check("[i:0][i:1557]", Render(Icon + "[i:0][i:1557]" + Icon, _ => 0));
Check(Prefix + "[c/ecbf11:史莱姆王][i:560]", Render(Template, id => id == NPCID.KingSlime ? 1 : 0));
Check(Prefix + "[c/ecbf11:克苏鲁之眼][i:43]", Render(Template, id => id == NPCID.EyeofCthulhu ? 1 : 0));
Check(Prefix + "[c/ecbf11:蜂后][i:1133]", Render(Template, id => id switch
{
    NPCID.KingSlime => 10, NPCID.QueenBee => 1, _ => 0
}));
int reads = 0;
Check(Prefix + "[c/ecbf11:月亮领主][i:3601]", Render(Template, _ => { reads++; return 1; }));
if (reads != 1) throw new Exception($"Expected one lookup, got {reads}");
Check("[i:{CurrentBossSpawnItemId}]{CurrentBossName}{unknown}",
    Render("[i:{{CurrentBossSpawnItemId}}]{{CurrentBossName}}{unknown}", _ => { reads++; return 0; }));
if (reads != 1) throw new Exception("Escaped tokens triggered a lookup");
Check("{CurrentBossName},{CurrentBossSpawnItemId}", string.Join(",", StatusPanelPlaceholders.ExtractTokens(Template)));

const string Open = "<gradient color=\"00ff00 ff00ff\">";
const string Close = "</gradient>";
const string BossLine = "[i:1557]" + Open + "boss进度：{CurrentBossName}" + Close + Icon;
var none = Render(BossLine, _ => 0);
Check("[i:1557][c/00ff00:b][c/1ae61a:o][c/33cc33:s][c/4db34d:s][c/669966:进][c/808080:度][c/996699:：][c/b34db3:尚][c/cc33cc:未][c/e61ae6:击][c/ff00ff:败]", none);
Check(none, Render(BossLine.Replace("<", @"\<"), _ => 0));
reads = 0;
Check("[c/00ff00:蜂][c/ff00ff:后][i:1133]", Render(Open + "{CurrentBossName}" + Icon + Close,
    id => { if (id == NPCID.QueenBee) reads++; return id == NPCID.QueenBee ? 1 : 0; }));
if (reads != 1) throw new Exception("Gradient read progress twice");
Check("[c/00ff00:{][c/808080:x][c/ff00ff:}]", Render(Open + "{{x}}" + Close, _ => 0));
Check("[c/00ff00:{][c/808080:x][c/ff00ff:}]", StatusPanelGradient.Render(Open + "{x}" + Close));
Check("[c/00ff00:A][i:42][c/808080::][c/ff00ff:B]", StatusPanelGradient.Render(Open + @"A[i:42]\:[c/ff0000:B]" + Close));
Check("[c/ff0000:你][c/00ff00:e\u0301][c/0000ff:𠀀]", StatusPanelGradient.Render("<gradient color=\"#FF0000  00ff00 0000ff\">你e\u0301𠀀" + Close));
Check("[c/00ff00:A] | [c/123456:B]", StatusPanelGradient.Render(Open + "A" + Close + " | <gradient color=\"123456\">B" + Close));
Check("", Render(Open + Icon + Close, _ => 0));
Check(Open + "尚未击败", Render(Open + "{CurrentBossName}", _ => 0));
Check("<gradient color=\"oops\">尚未击败" + Close, Render("<gradient color=\"oops\">{CurrentBossName}" + Close, _ => 0));
Check(Open + "未解析" + Close, StatusPanelGradient.Render("{PlayerName}", _ => Open + "未解析" + Close));
var longLine = new string('色', 5000) + "[i:1557]";
Check(longLine, StatusPanelGradient.FitStatusText(StatusPanelGradient.Render(Open + longLine + Close)));
Check(none, StatusPanelGradient.FitStatusText(none));
var limit = new string('色', 19999);
Check(limit + "…", StatusPanelGradient.FitStatusText(limit + "𠀀𠀀"));
Check(new string('a', 59994) + "…", StatusPanelGradient.FitStatusText(new string('a', 59994) + "[i:1557]"));
