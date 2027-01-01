import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
test(
  "真实 SQLite、游戏端分级处理、REST 与无 AntiCheat 引用的独立插件",
  { timeout: 180000 },
  () => {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    fs.mkdirSync(path.join(root, "tmp"), { recursive: true });
    const dir = fs.mkdtempSync(path.join(root, "tmp/ac-tier-"));
    const write = (file, s) => fs.writeFileSync(path.join(dir, file), s);
    fs.mkdirSync(path.join(dir, "other"));
    const header =
      '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings>';
    write("other/Other.csproj", header + "</PropertyGroup></Project>");
    write(
      "other/Plugin.cs",
      `using TShockAPI;
 public static class OtherPlugin {
   public static Func<TSPlayer,string,string,string,int>? Current=>AppDomain.CurrentDomain.GetData("tsweb.anti-cheat.report.v1") as Func<TSPlayer,string,string,string,int>;
 }
 namespace TShockAPI{
    public class Account{public int ID=7;}
    public class TSPlayer{public string Name="Player";public int Index=0;public bool Active=true,IsLoggedIn=true;public Account Account=new();
       public void Kick(params object[] args){}public string LastWhisper="";public void SendMessage(params object[] args){LastWhisper=(string)args[0];}}
    public static class TShock{public static string SavePath=".";public static TSPlayer[] Players=[];
      public static class UserAccounts{public static Account GetUserAccountByName(string s)=>new();}
      public static class Log{public static void ConsoleError(string s)=>Console.WriteLine(s);}
      public static class Utils{public static string Last="";public static void Broadcast(string s,int c){Last=s;}}
    }
 }`,
    );
    write(
      "Run.csproj",
      header +
        '<OutputType>Exe</OutputType></PropertyGroup><ItemGroup><Compile Remove="other/**/*.cs"/><ProjectReference Include="other/Other.csproj"/><PackageReference Include="Newtonsoft.Json" Version="13.0.3"/><PackageReference Include="Microsoft.Data.Sqlite" Version="9.0.0"/><EmbeddedResource Include="penalties.json" LogicalName="penalties.json"/></ItemGroup></Project>',
    );
    for (const f of ["BroadcastText.cs", "PenaltyStore.cs", "Penalties.cs", "penalties.json"])
      fs.copyFileSync(
        new URL("../plugin/" + f, import.meta.url),
        path.join(dir, f),
      );
    fs.copyFileSync(
      new URL("fixtures/penalties.cs", import.meta.url),
      path.join(dir, "Check.cs"),
    );
    const r = spawnSync(
      "dotnet",
      [
        "run",
        "--project",
        "Run.csproj",
        "-c",
        "Release",
        "-p:NuGetAudit=false",
      ],
      { cwd: dir, timeout: 165000, encoding: "utf8" },
    );
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /penalty checks passed/);
  },
);
