export const bytes = value => {
  if (!Number.isFinite(value)) return '—';
  if (Math.abs(value) < 1024) return value.toFixed(0) + ' B';
  if (Math.abs(value) < 1048576) return (value / 1024).toFixed(1) + ' KiB';
  return (value / 1048576).toFixed(2) + ' MiB';
};
export const number = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : '—';
export const time = value => value ? new Date(value).toLocaleTimeString() : '—';
export const triggerLabel = value => ({manual:'手动基础留档',automatic:'自动异常留档',profile:'深度诊断结果'}[value] || '历史留档');
export const rate = (row, key, seconds) => seconds > 0 ? (row?.[key] || 0) / seconds : null;
export function mergeSamples(previous, incoming) {
  const byId = new Map(previous.map(s => [s.sequence, s]));
  for (const sample of incoming) if (Number.isFinite(sample.sequence) && Number.isFinite(sample.time)) byId.set(sample.sequence, sample);
  return [...byId.values()].sort((a, b) => a.sequence - b.sequence).slice(-600);
}
export function curve(samples, field) {
  const points = samples.slice(-120).map(s => [s.time, field(s)]).filter(p => Number.isFinite(p[1]));
  if (!points.length) return { path: '', max: 0, start: 0, end: 0 };
  const max = Math.max(1, ...points.map(p => p[1])), start = points[0][0], end = points.at(-1)[0];
  return { max, start, end, path: points.map(([t, v]) => `${((t - start) / Math.max(1000, end - start) * 1000).toFixed(2)},${(110 - v / max * 100).toFixed(2)}`).join(' ') };
}
export function downloadIncident(record, transport) {
  const anonymous = s => ({ ...s, world: { ...s.world, players: [] },
    players: (s.players || []).map(p => ({ ...p, name: `玩家#${p.id}` })),
    connections: (s.connections || []).map(p => ({ ...p, name: `玩家#${p.id}` })) });
  const payload = { format: 'tsweb-performance-incident', schema: 2, exportedAt: new Date().toISOString(),
    incident: { ...record, samples: (record.samples || []).map(anonymous) },
    transport, notes: ['流量是游戏包层发送尝试，不含 TCP/IP 开销与确认。', '延迟按来源分别测量；相关性不等于因果。', '插件回调耗时包含嵌套调用，不可相加作为 CPU 时间。'] };
  return downloadJson(payload, `performance-event-${record.id}.json`);
}
export function downloadReport(report) {
  if (report?.format !== 'tsweb-performance-report' || report.schema !== 2 || !Array.isArray(report.samples) || !Array.isArray(report.rawFrames) || !Array.isArray(report.profiles))
    throw new Error('诊断文件格式不兼容，请更新性能诊断插件');
  const stamp = new Date(report.exportedAt).toISOString().replace(/[:.]/g, '-');
  return downloadJson(report, `performance-report-${stamp}.json`);
}
function downloadJson(payload, filename) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  try { a.href = url; a.download = filename; a.click(); }
  finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
