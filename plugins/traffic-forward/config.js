export function error(status, message) { return Object.assign(new Error(message), { status }); }
export function validateConfig(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw error(400, '缺少流量转发配置');
  const flags = ['enabled', 'httpEnabled', 'sshEnabled', 'terminalEnabled'];
  const limits = { httpPort: [0, 65535], sshPort: [1, 65535], detectTimeoutMs: [100, 10000], handshakeTimeoutMs: [1000, 30000], maxSshSessions: [1, 64], idleTimeoutSeconds: [30, 86400] };
  if (Object.keys(value).some(key => !flags.includes(key) && !Object.hasOwn(limits, key))) throw error(400, '存在未知配置项');
  for (const key of flags) if (typeof value[key] !== 'boolean') throw error(400, `${key} 必须为布尔值`);
  for (const [key, [min, max]] of Object.entries(limits)) if (!Number.isInteger(value[key]) || value[key] < min || value[key] > max) throw error(400, `${key} 须为 ${min}–${max} 的整数`);
  return { ...value };
}
export function revision(value) {
  if (!/^[a-f0-9]{64}$/.test(value || '')) throw error(400, '请先读取最新配置');
  return value;
}
