const revision = new URL(import.meta.url).search;
const { default: access } = await import(`./access.js${revision}`);
const { GameplayService } = await import(`./service.js${revision}`);
export const name = 'gameplay-settings';
export const inject = ['webServer', 'auth', 'servers', 'tshock'];
export function apply(ctx) {
  try {
    const service = new GameplayService(ctx), controllers = new Set();
    const app = ctx.auth.access.policyApp(ctx.webServer.app, access, ctx);
    ctx.on('dispose', () => { service.disposed = true; for (const c of controllers) c.abort(); });
    const route = handler => async (req, res) => {
      const controller = new AbortController(); controllers.add(controller);
      const closed = () => { if (!res.writableFinished) controller.abort(); };
      res.on('close', closed);
      try { const result = await handler(req, controller.signal); if (!res.destroyed) res.json(result); }
      catch (err) { if (!res.headersSent && !res.destroyed) res.status(err.status || 502).json({ error: err.message }); }
      finally { controllers.delete(controller); res.off('close', closed); }
    };
    const actor = req => String(req.user?.username || req.auth?.username || '面板管理员');
    app.get('/api/gameplay-settings/config', route((req, signal) => service.call(req.headers['x-server-id'], 'config', {}, signal)));
    app.get('/api/gameplay-settings/status', route((req, signal) => service.call(req.headers['x-server-id'], 'status', {}, signal)));
    app.post('/api/gameplay-settings/config', route(async (req, signal) => {
      await req.operationAudit?.watch?.({
        permission: 'gameplay-settings.read',
        read: async () => (await service.call(req.headers['x-server-id'], 'config', {}, signal)).config,
        saved: data => data.config || data.snapshot?.config,
        select: (c, add) => {
          add.fields(c, { deathMode: '死亡模式', pvpMode: '对战模式', resetRandomTeamsOnWorldChange: '换图重置队伍',
          hardcoreAccountDeath: '硬核账号死亡', allowPlayerTeamSwitch: '允许换队', teamSwitchCooldownEnabled: '换队冷却', teamSwitchCooldownMinutes: '冷却分钟' })
        add('teams', '可用队伍', c.enabledTeams?.join('、'))
        add('admins', '观战管理员', c.spectatorAdmins?.join('、'))
        add('drop.enabled', '中核掉落规则', c.mediumcoreDrops?.enabled)
        for (const [key, label] of [['inventory', '物品栏'], ['equipment', '装备栏']])
          add.fields(c.mediumcoreDrops?.[key], { range: '范围', keep: '保留' }, 'drop.' + key + '.', label + ' · ')
        }
      })
      return service.save(req.headers['x-server-id'], req.body, actor(req), signal)
    }));
    const teams = method => route(async (req, signal) => {
      const id = req.headers['x-server-id']
      await req.operationAudit?.watch?.({
        permission: 'gameplay-settings.read',
        read: async () => (await service.call(id, 'config', {}, signal)).teams,
        saved: data => data.teams, describe: () => ({ target: req.body?.accountId ? '账号 #' + req.body.accountId : '全部队伍' }),
        select: (data, add) => {
          add('generation', '分队轮次', data.generation)
          for (const p of data.players || []) add('account.' + p.accountId, p.name + ' · 队伍', p.team)
        }
      })
      return service[method](id, req.body, actor(req), signal)
    })
    app.post('/api/gameplay-settings/teams/reset', teams('reset'))
    app.post('/api/gameplay-settings/teams/assign', teams('assign'))
    app.get('/api/gameplay-settings/operations/:operationId', route((req, signal) => {
      if (!/^[a-zA-Z0-9-]{16,80}$/.test(req.params.operationId)) throw Object.assign(new Error('操作编号无效'), { status: 400 });
      return service.call(req.headers['x-server-id'], 'operation', { operationId: req.params.operationId }, signal);
    }));
  } catch (err) { console.error('[gameplay-settings] 初始化失败：' + err.message); throw err; }
}
