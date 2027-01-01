using Newtonsoft.Json.Linq;
using TsWebHistory;
using TShockAPI;

static class CommandChecks
{
    private static int checks;
    private static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    private static void Assert(bool ok, string message) { if (!ok) throw new Exception(message); checks++; }
    private static Cell Cell(int x, int type) => new(x,8,new(StringComparer.Ordinal){["active"]="1",["type"]=type.ToString(),["wall"]="0",["object"]=$"{x},8,1,1"});
    private static Edit Edit(int x,int before,int after,long? time=null,string account="1") => new(0,WorldState.World,time??Now-1000,account,"Alice","player",17,new(){new(Cell(x,before),Cell(x,after))});
    private static void Tick(HistoryEngine e, HistoryCommands c) { e.Tick(); c.Tick(); Thread.Sleep(1); }
    private static void Wait(HistoryEngine e, HistoryCommands c, Func<bool> check, string message)
    {
        for(var n=0;n<15000;n++){Tick(e,c);if(check())return;}throw new Exception(message);
    }
    private static void Run(HistoryCommands c, TSPlayer p,string name,params string[] args)
    {
        var command=Commands.ChatCommands.Single(cmd=>cmd.Names.Contains(name));
        if(command.CanRun(p))command.CommandDelegate(new(p,args));
        c.Tick();
    }
    private static void UntilMessage(HistoryEngine e,HistoryCommands c,TSPlayer p,int start,string contains) => Wait(e,c,()=>p.Messages.Skip(start).Any(m=>m.Contains(contains)),contains+" missing: "+string.Join("\n",p.Messages.Skip(start)));
    private static JObject Poll(HistoryEngine e, object ticket)
    {
        var id=JObject.FromObject(ticket).Value<string>("taskId")!;
        for(var n=0;n<15000;n++){e.Tick();var r=JObject.FromObject(e.Poll("tester",id));if(r.Value<string>("state") is not ("queued" or "running" or "prepared"))return r;Thread.Sleep(1);}throw new Exception("engine task timed out");
    }
    public static void Main(string[] args)
    {
        Directory.CreateDirectory(args[0]);
        var p=new TSPlayer{Index=1,Permissions=new(){"*"}};TShock.Players[1]=p;
        var other=new TSPlayer{Index=2,Name="Bob",Account=new(2,"Bob"),Permissions=new(){"*"}};TShock.Players[2]=other;
        var path=Path.Combine(args[0],"commands.sqlite");
        using(var store=new HistoryStore(path)){store.Save(Edit(20,1,2));store.Save(Edit(21,1,3));}
        WorldState.Set(Cell(20,2));WorldState.Set(Cell(21,3));
        using(var e=new HistoryEngine(path))
        {
            e.Tick();
            using(var c=new HistoryCommands(e))
            {
                Assert(Commands.ChatCommands.Count==6,"six commands registered");
                foreach(var alias in new[]{"history","历史","rollback","回溯","reenact","复现","rundo1","撤销","prunehist","删除历史","hreset","重置历史"})Assert(Commands.ChatCommands.Any(cmd=>cmd.Names.Contains(alias)),alias+" registered");
                var start=p.Messages.Count;Run(c,p,"history","Alice","1h");UntilMessage(e,c,p,start,"地图编辑 2 条");Assert(p.Messages.Skip(start).Any(m=>m.Contains("Alice")),"history displays stored actor");
                Run(c,p,"history");var hit=new GetDataHandlers.TileEditEventArgs(p,20,8);GetDataHandlers.TileEdit.Invoke(hit);Assert(hit.Handled,"inspect blocks the probing edit");start=p.Messages.Count;UntilMessage(e,c,p,start,"地图编辑 1 条");Assert(WorldState.Read(20,8).Int("type")==2,"inspect never edits world");
                start=p.Messages.Count;Run(c,p,"rollback","Alice","1h","2");UntilMessage(e,c,p,start,"预览：");Assert(WorldState.Read(20,8).Int("type")==2,"rollback requires confirmation");
                var denied=other.Messages.Count;Run(c,other,"rollback","confirm");Assert(other.Messages.Skip(denied).Any(m=>m.Contains("没有属于")),"other user cannot confirm preview");
                start=p.Messages.Count;Run(c,p,"rollback","confirm");UntilMessage(e,c,p,start,"完成：应用 2 组");Assert(WorldState.Read(20,8).Int("type")==1&&WorldState.Read(21,8).Int("type")==1,"rollback uses real plan execution");
                start=p.Messages.Count;Run(c,p,"rundo1");UntilMessage(e,c,p,start,"预览：");Assert(WorldState.Read(20,8).Int("type")==1,"undo also requires confirmation");
                start=p.Messages.Count;Run(c,p,"rundo1","confirm");UntilMessage(e,c,p,start,"完成：应用 2 组");Assert(WorldState.Read(20,8).Int("type")==2,"undo restores applied result");
                start=p.Messages.Count;Run(c,p,"rollback","Alice","1h","2");UntilMessage(e,c,p,start,"预览：");Run(c,p,"rollback","cancel");Run(c,p,"rollback","confirm");Assert(p.Messages.Last().Contains("没有属于"),"cancel invalidates confirmation");
                start=p.Messages.Count;Run(c,p,"rollback","Alice","1h","2");UntilMessage(e,c,p,start,"预览：");WorldState.Set(Cell(20,9));start=p.Messages.Count;Run(c,p,"rollback","confirm","force");UntilMessage(e,c,p,start,"[History]");
                for(int n=0;n<100;n++)Tick(e,c);Assert(WorldState.Read(20,8).Int("type")==9,"force cannot bypass changes after preview");
                start=p.Messages.Count;Run(c,p,"rollback","Alice","1h","2");UntilMessage(e,c,p,start,"预览：");p.Permissions.Clear();Run(c,p,"rollback","confirm");for(int n=0;n<20;n++)Tick(e,c);Assert(WorldState.Read(20,8).Int("type")==9,"revoked permissions prevent confirm");p.Permissions.Add("*");
                start=p.Messages.Count;Run(c,p,"rollback","Alice","1h","2");UntilMessage(e,c,p,start,"预览：");Run(c,p,"rollback","confirm","force");p.Permissions.Clear();for(int n=0;n<100;n++)Tick(e,c);Assert(WorldState.Read(20,8).Int("type")==9,"revocation also blocks accepted async execution");p.Permissions.Add("*");
                var console=new TSPlayer{Index=-1,Name="Server",Account=null,Permissions=new(){"*"}};Run(c,console,"rollback","Alice","1h","2");Assert(console.Messages.Last().Contains("中心坐标"),"console requires explicit center");
                start=p.Messages.Count;Run(c,p,"history","Alice","0s");Assert(p.Messages.Last().Contains("时间须"),"zero time rejected");Run(c,p,"history","Alice","367d");Assert(p.Messages.Last().Contains("时间须"),"year limit enforced");Run(c,p,"rollback","Alice","1h","500");Assert(p.Messages.Last().Contains("范围须"),"radius bound enforced");
                p.Permissions.Clear();p.Permissions.Add("history.get");start=p.Messages.Count;Run(c,p,"history","#1","1h");UntilMessage(e,c,p,start,"地图编辑 2 条");Assert(p.Messages.Skip(start).Any(m=>m.Contains("地图编辑 2 条")),"old history.get permission works");
                p.Permissions.Clear();p.Permissions.Add("history.manage");Assert(!Commands.ChatCommands.Single(cmd=>cmd.Names.Contains("hreset")).CanRun(p),"manage cannot escalate to history.admin");p.Permissions.Add("*");
                start=p.Messages.Count;Run(c,p,"hreset");Assert(p.Messages.Last().Contains("confirm"),"reset requires confirmation");Run(c,p,"hreset","cancel");Assert(p.Messages.Last().Contains("已取消"),"reset cancellation");
                Run(c,p,"history");p.Account=new(3,"Changed");var changed=new GetDataHandlers.TileEditEventArgs(p,20,8);GetDataHandlers.TileEdit.Invoke(changed);Assert(!changed.Handled,"account switch clears inspect authority");p.Account=new(1,"Alice");
                Run(c,p,"history");var prior=p;var reused=new TSPlayer{Index=1,Permissions=new(){"*"}};TShock.Players[1]=reused;var reusedHit=new GetDataHandlers.TileEditEventArgs(reused,20,8);GetDataHandlers.TileEdit.Invoke(reusedHit);Assert(!reusedHit.Handled,"slot reuse cannot inherit inspection");TShock.Players[1]=prior;
            }
            Assert(Commands.ChatCommands.Count==0,"hot unload removes only own commands");
            var noHandler=new GetDataHandlers.TileEditEventArgs(p,20,8);GetDataHandlers.TileEdit.Invoke(noHandler);Assert(!noHandler.Handled,"unload removes tile handler");
        }
        Replay(args[0],p);Maintenance(args[0]);Collision(args[0]);
        Console.WriteLine("History command checks passed: "+checks);
    }
    private static void Replay(string folder,TSPlayer p)
    {
        var path=Path.Combine(folder,"replay.sqlite");
        using(var s=new HistoryStore(path)){s.Save(Edit(30,1,2));s.Save(Edit(30,2,3));}
        var forward=Planning.Collapse(new[]{Edit(30,1,2) with {Id=1},Edit(30,2,3) with {Id=2}},true).Single();
        Assert(forward.Before.Int("type")==1&&forward.After.Int("type")==3,"forward collapse applies chronological final state");
        WorldState.Set(Cell(30,1));p.TileX=30;
        using var e=new HistoryEngine(path);e.Tick();using var c=new HistoryCommands(e);
        var n=p.Messages.Count;Run(c,p,"reenact","Alice","1h","1");UntilMessage(e,c,p,n,"预览：");Assert(WorldState.Read(30,8).Int("type")==1,"reenact waits for confirm");
        n=p.Messages.Count;Run(c,p,"reenact","confirm");UntilMessage(e,c,p,n,"完成：应用 1 组");Assert(WorldState.Read(30,8).Int("type")==3,"reenact restores latest forward state");
        n=p.Messages.Count;Run(c,p,"rundo1");UntilMessage(e,c,p,n,"预览：");n=p.Messages.Count;Run(c,p,"rundo1","confirm");UntilMessage(e,c,p,n,"完成：应用 1 组");Assert(WorldState.Read(30,8).Int("type")==1,"reenact is undoable");
    }
    private static void Maintenance(string folder)
    {
        var path=Path.Combine(folder,"maintenance.sqlite");
        using(var s=new HistoryStore(path)){s.Save(Edit(40,1,2,Now-3*86400000));s.Save(Edit(41,1,2));s.RetentionDays=30;}
        using(var e=new HistoryEngine(path))
        {
            e.Tick();var ticket=e.Prune("tester",Now-86400000);bool busy=false;try{e.Query("other",new("","",Now-10000,Now));}catch(InvalidOperationException){busy=true;}Assert(busy,"maintenance closes snapshot admission");
            var result=Poll(e,ticket);Assert(result.Value<string>("state")=="completed"&&result["result"]!.Value<long>("deleted")==1,"prune removes old events only");
            var reset=Poll(e,e.Prune("tester",0,true));Assert(reset.Value<string>("state")=="completed"&&reset["result"]!.Value<long>("deleted")==1,"reset clears remaining audit records");
            using var s=new HistoryStore(path);Assert(s.Query(new(WorldState.World,"",0,long.MaxValue),long.MaxValue).Count==0,"reset committed deletion");Assert(s.RetentionDays==30,"reset preserves configured retention");
        }
        var blocked=Path.Combine(folder,"blocked.sqlite");using(var s=new HistoryStore(blocked)){s.Save(Edit(42,1,2));s.Task(Guid.NewGuid().ToString("N"),WorldState.World,"other","needs-review",new{});}
        using(var e=new HistoryEngine(blocked)){e.Tick();Assert(Poll(e,e.Prune("tester",0,true)).Value<string>("state")=="failed","reset refuses unresolved write evidence");using var s=new HistoryStore(blocked);Assert(s.Query(new(WorldState.World,"",0,long.MaxValue),long.MaxValue).Count==1,"failed reset preserves original data");}
        var fault=Path.Combine(folder,"fault.sqlite");File.WriteAllText(fault+".audit-gap","123: original audit gap");using(var e=new HistoryEngine(fault)){e.Tick();Assert(Poll(e,e.Prune("tester",0,true)).Value<string>("state")=="completed","empty reset completes under audit fault");Assert(File.ReadAllText(fault+".audit-gap")=="123: original audit gap"&&!JObject.FromObject(e.Status()).Value<bool>("healthy"),"reset cannot bypass audit fault protection");}
    }
    private static void Collision(string folder)
    {
        var existing=new Command(new(){"history.get"},_=>{},"history");Commands.ChatCommands.Add(existing);
        using(var e=new HistoryEngine(Path.Combine(folder,"collision.sqlite")))
        {
            bool refused=false;try{using var c=new HistoryCommands(e);}catch(InvalidOperationException){refused=true;}Assert(refused,"legacy command collision refuses ambiguous registration");Assert(Commands.ChatCommands.Count==1&&Commands.ChatCommands[0]==existing,"collision cleanup preserves the other plugin");
        }
        Commands.ChatCommands.Remove(existing);
    }
}
