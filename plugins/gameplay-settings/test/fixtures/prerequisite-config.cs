using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
namespace TShockAPI;
public class TestSettings
{
    public bool Enabled,RequireLogin,SoftcoreOnly,MediumcoreOnly,HardcoreOnly;
    public bool KickOnMediumcoreDeath,BanOnMediumcoreDeath,KickOnHardcoreDeath,BanOnHardcoreDeath;
    public string PvPMode="normal";
}
public class NativeConfig
{
    public TestSettings Settings=new();
    [JsonIgnore] public int Reads;
    [JsonIgnore] public bool FailNextRead;
    public TestSettings Read(string path,out bool incomplete)
    {
        Reads++;
        if(FailNextRead){FailNextRead=false;throw new IOException("reload failed");}
        return ConvertJson(File.ReadAllText(path),out incomplete);
    }
    public TestSettings ConvertJson(string text,out bool incomplete)
    {incomplete=false;Settings=JObject.Parse(text)["Settings"]!.ToObject<TestSettings>()!;return Settings;}
}
public static partial class TShock
{
    public static string SavePath="";
    public static NativeConfig Config=new(),ServerSideCharacterConfig=new();
}
