const revision = new URL(import.meta.url).search;
const { default: access } = await import(`./access.js${revision}`);
const { ShopService } = await import(`./service.js${revision}`);
export const name = 'shopui';
export const inject = ['webServer', 'auth', 'servers', 'tshock'];
export function apply(ctx) {
  try {
    const service = new ShopService(ctx);
    const app = ctx.auth.access.policyApp(ctx.webServer.app, access, ctx);
    let disposed = false;
    ctx.on('dispose', () => { disposed = true; });
    const handle = write => async (req, res) => {
      try {
        if (disposed) throw Object.assign(new Error('插件已停用'), { status: 503 });
        if (write) await req.operationAudit?.watch?.({
          permission: 'shopui.config.read',
          read: async () => (await service.call(req.headers['x-server-id'], false)).config,
          saved: data => data.config,
          select: (c, add) => {
            add.fields(c, { enabled: '启用商店', summonItemId: '召唤物品 ID' })
            add('unlock', '解锁条件', JSON.stringify(c.unlockCondition))
            add.list(c.shops, 'shops', '商店', 'key', { name: '名称' }, true)
            for (const shop of c.shops) {
              add('show.' + shop.key, shop.name + ' · 可见条件', JSON.stringify(shop.visibilityCondition))
              add.list(shop.items, 'items.' + shop.key, shop.name + ' · 槽位', 'slot', { itemId: '物品 ID', price: '价格', stack: '数量' })
              for (const item of shop.items) add('condition.' + shop.key + '.' + item.slot, shop.name + ' · 槽位 ' + item.slot + ' · 条件', JSON.stringify(item.condition))
            }
            add.list(c.statueControls, 'statues', '雕像', 'slot', { statueItemId: '物品 ID', targetShopIndex: '目标商店', name: '名称' })
          }
        })
        const result = await service.call(req.headers['x-server-id'], write, req.body);
        if (!res.destroyed) res.json(result);
      } catch (err) { if (!res.headersSent) res.status(err.status || 502).json({ error: err.message }); }
    };
    app.get('/api/shopui/config', handle(false));
    app.post('/api/shopui/config', handle(true));
  } catch (err) { console.error('[shopui] 初始化失败：' + err.message); throw err; }
}
