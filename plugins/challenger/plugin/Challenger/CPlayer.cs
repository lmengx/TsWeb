using Terraria;
using TShockAPI;

namespace Challenger;

public class CPlayer
{
    public TSPlayer me;

    public bool tips;
    internal long NextConfusion;
    internal long NextGelDrop;

    public int index = 255;

    private bool _isActive;

    public int ExtraMana = 0;

    internal ArmorSurvivalState Survival = new(Environment.TickCount64);


    public int FossilArmorEffectProjIndex = -1;

    public int CrimsonArmorEffectTimer = 0;

    public int ShadowArmorEffectTimer = 0;

    public int SpiderArmorEffectTimer = 0;

    public bool HallowedArmorState = true;

    public int SpectreArmorEffectProjIndex = -1;

    public int CthulhuShieldTime = 0;

    public bool isActive
    {
        get => this.me != null && this.index >= 0 && this.index < Main.player.Length && this.me.Active && this.index == this.me.Index && this.me.TPlayer != null && this.index == this.me.TPlayer.whoAmI && this.me.TPlayer.active && this._isActive;
        set => this._isActive = value;
    }

    public CPlayer(TSPlayer? me, bool tips)
    {
        if (me == null)
        {
            this.me = new TSPlayer(-1);
            this.index = 255;
            this.tips = true;
            this.isActive = false;
        }
        else
        {
            this.me = me;
            this.index = me.Index;
            this.tips = tips;
            this.isActive = true;
        }
    }
}
