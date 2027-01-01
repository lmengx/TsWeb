using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using System.Text.Json;

namespace DimensionsLab;

[ApiVersion(2,1)]
public sealed class Observer(Main game) : TerrariaPlugin(game)
{
    public override string Name => "Dimensions.Lab";
    public override string Author => "TSWeb integration tests";
    public override Version Version => new(1,0);
    public override string Description => "Local test world observer";
    volatile string state = "";
    int index = -1, frame;
    const int Marker = 3;
    public override void Initialize()
    {
        if (Environment.GetEnvironmentVariable("DIMENSIONS_INVENTORY_LAB") != "1") return;
        TShock.RestApi.Register(new SecureRestCommand("/data/dimensions/lab", _ =>
            new RestObject("200") { {"state", state} }, "tsweb.dimensions.manage"));
        ServerApi.Hooks.GameUpdate.Register(this, Tick);
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing) ServerApi.Hooks.GameUpdate.Deregister(this, Tick);
        base.Dispose(disposing);
    }
    void Tick(EventArgs args)
    {
        if (++frame % 4 != 0 || Main.spawnTileX < 10 || Main.spawnTileY < 10) return;
        if (index < 0)
        {
            int x = Main.spawnTileX + 2, y = Main.spawnTileY - 2;
            if (Chest.FindChest(x, y) != -1) throw new InvalidOperationException("fixture already occupied");
            index = Chest.CreateChest(x, y);
            if (index < 0) return;
        }
        var test = Main.chest[index];
        var players = new List<object>();
        foreach (var p in TShock.Players)
        {
            if (p?.IsLoggedIn != true || !p.TPlayer.active) continue;
            var data = new PlayerData(false);
            data.CopyCharacter(p);
            var a=p.TPlayer;
            players.Add(new {name=p.Name, id=p.Index, chest=a.chest, x=(int)a.position.X, y=(int)a.position.Y,
                count=data.inventory.Where(i=>i.NetId==Marker).Sum(i=>i.Stack)});
        }
        var ground=new List<object>();
        for (int i=0;i<400;i++){
            var item=Main.item[i];
            if (item!=null && !item.IsAir && item.type==Marker && item.stack>0)
                ground.Add(new {id=i,owner=item.playerIndexTheItemIsReservedFor,count=item.stack});
        }
        var chests=0;
        foreach(var c in Main.chest) if(c!=null)
            foreach(var i in c.item) if(i!=null && i.type==Marker)chests+=i.stack;
        var result = new {frame,index,x=test.x,y=test.y,players,ground,chests,slot=test.item[0]?.stack??0};
        state = JsonSerializer.Serialize(result);
    }
}
