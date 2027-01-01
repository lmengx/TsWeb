import { createApp, reactive } from 'vue';
import History from '../../ui/History.vue';
import '../../../../client/theme.css';

const calls = [], jobs = new Map();
let sequence = 0, probed = false;
const task = result => { const taskId = String(++sequence); jobs.set(taskId, { state: 'completed', result }); return { taskId }; };
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const host = {
  state: reactive({ serverId: 'fixture', token: 'fixture' }),
  canFeature: () => true,
  api: async (url, options = {}) => {
    calls.push({ url, method: options.method, json: options.json });
    const suffix = url.replace('/api/history/', '');
    if (suffix === 'status') return {
      healthy: probed, error: probed ? "" : "SQLite Error 1: 'cannot rollback - no transaction is active'.",
      auditGap: probed ? null : { loadedAtStartup: true, detectedAt: 1794226205000, reason: "SQLite Error 1: 'cannot rollback - no transaction is active'." },
      currentError: probed ? '' : '检测用当前故障', writeProbe: true, auditRecovery: true, version: '2.8.1', queued: 0, writerAlive: true,
      writerActivity: 'idle', retention: { retentionDays: 7, maxDatabaseSizeMB: 384, storage: { databaseBytes: 157286400, usedBytes: 125829120, oldestTime: 1794226205000 },
        chest: { retentionDays: 30, maxDatabaseSizeMB: 128, storage: { databaseBytes: 52428800, usedBytes: 47185920, oldestTime: 1794226205000 } } },
    };
    if (suffix === 'retry') { probed = true; return task({ message: '刷新恢复成功，异常状态已清除，已恢复使用' }); }
    if (suffix === 'players') return task([{ account: '1', player: '测试玩家' }]);
    if (suffix === 'catalog') return task({ rows: Array.from({length: 85}, (_, i) => ({item: i+1, name: `测试方块 ${i+1}`, tile: i, style: 0, wall: 0})) });
    if (suffix === 'map') return task({ mapId: 'fixture', world: 'fixture', width: 8400, height: 2400,
      map: { base64: pixel, started: 1 }, snapshot: { format: 'tsweb-tiles-v1', chunks: {} } });
    if (suffix === 'query') return task({ queryId: 'fixture', total: 0, width: 8400, height: 2400, marks: [], events: { rows: [], next: null } });
    if (suffix.startsWith('task?') || suffix.startsWith('map-task?')) return jobs.get(new URLSearchParams(suffix.split('?')[1]).get('taskId'));
    throw Error('Unexpected fixture endpoint: ' + suffix);
  },
};
const app = createApp(History);
app.provide(Symbol.for('tsweb.vue.host'), host);
app.mount('#app');
window.qa = { calls };
