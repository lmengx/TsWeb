using Terraria;
using TShockAPI;
using Receipt = System.Action<object, TShockAPI.GetDataHandlers.PlayerSlotEventArgs, int, int, long, (int Slot, Terraria.Item Item)[]>;

namespace TsWeb.Balance;

// Source-linked into two isolated plugin contexts. Only BCL, OTAPI and TShock
// types cross the boundary. Neither side keeps a reference to the other DLL.
internal static class ShopPurchaseBridge
{
    private const string Provider = "tsweb.item-balance.v1.shopui.provider";
    private const string Receiver = "tsweb.item-balance.v1.shopui.receiver";

    internal static IDisposable Listen(Receipt receive) => new Lease(Receiver, receive);

    internal static Registration Register(object plugin) => new(plugin);

    internal sealed class Registration(object plugin) : IDisposable
    {
        private readonly Lease lease = new(Provider, new object());

        internal void Commit(GetDataHandlers.PlayerSlotEventArgs packet, int deliverySlot, int delta,
            long price, (int Slot, Item Item)[] before)
        {
            // Resolve on use so either plugin can load first or be replaced.
            if (!lease.Current || AppDomain.CurrentDomain.GetData(Receiver) is not Receipt receive) return;
            try { receive(plugin, packet, deliverySlot, delta, price, before); }
            catch (Exception ex)
            {
                // An observer failure must never roll back or repeat a completed purchase.
                TShock.Log.ConsoleError("[ShopUI] 反作弊成交核对失败：" + ex.Message);
            }
        }

        public void Dispose() => lease.Dispose();
    }

    private sealed class Lease : IDisposable
    {
        private readonly string key;
        private readonly object value;
        internal Lease(string key, object value)
        {
            this.key = key;
            this.value = value;
            lock (AppDomain.CurrentDomain) AppDomain.CurrentDomain.SetData(key, value);
        }
        internal bool Current => ReferenceEquals(AppDomain.CurrentDomain.GetData(key), value);
        public void Dispose()
        {
            lock (AppDomain.CurrentDomain)
                if (Current) AppDomain.CurrentDomain.SetData(key, null);
        }
    }
}
