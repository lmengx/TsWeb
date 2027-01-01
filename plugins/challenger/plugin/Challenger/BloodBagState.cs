namespace Challenger;

internal sealed class BloodBagState
{
    internal const int LifetimeTicks = 3600;
    internal const int PickupDelayTicks = 60;
    internal int Age { get; private set; }
    internal bool CanPlayerCollect => Age >= PickupDelayTicks;
    internal bool Advance() => ++Age < LifetimeTicks;

    internal static int EnemyHealing(int life, int maximum, int requested, float ratio)
    {
        if (life <= 0 || maximum <= 0 || requested <= 0 || !float.IsFinite(ratio) || ratio <= 0) return 0;
        double limit = Math.Min(int.MaxValue, Math.Floor((double)maximum * ratio));
        return (int)Math.Max(0, Math.Min(requested, limit - life));
    }

    // 线段与扩张后的实体矩形相交，返回首次接触位置（0..1）。外观半径为 5 像素。
    internal static bool Intersect(float x0, float y0, float x1, float y1,
        float left, float top, float width, float height, out float contact)
    {
        float enter = 0, exit = 1;
        contact = float.PositiveInfinity;
        if (!Clip(x0, x1 - x0, left - 5, left + width + 5, ref enter, ref exit) ||
            !Clip(y0, y1 - y0, top - 5, top + height + 5, ref enter, ref exit)) return false;
        contact = enter;
        return true;
    }

    private static bool Clip(float origin, float delta, float min, float max, ref float enter, ref float exit)
    {
        if (Math.Abs(delta) < 0.00001f) return origin >= min && origin <= max;
        float a = (min - origin) / delta, b = (max - origin) / delta;
        enter = Math.Max(enter, Math.Min(a, b));
        exit = Math.Min(exit, Math.Max(a, b));
        return enter <= exit;
    }
}
