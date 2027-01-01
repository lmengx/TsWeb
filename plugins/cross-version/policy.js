export const DEFAULT_CONFIG = Object.freeze({ allowAnyVersion: false, minimumProtocol: 319 });
const CLIENT_VERSIONS = {
  319: [{ version: '1.4.5.6' }],
  326: [{ version: '1.4.5.8' }],
  329: [{ version: '1.4.6.1' }, { version: '1.4.6.2', pending: true }],
};

export function clientVersions(protocol, fallback) {
  const versions = CLIENT_VERSIONS[protocol] ?? [];
  if (!fallback || versions.some(item => item.version === fallback)) return versions;
  return [{ version: fallback }, ...versions];
}

export function supportedClients({ config, runtime, packages }) {
  const allowed = protocol => !config.allowAnyVersion || protocol >= config.minimumProtocol;
  const { serverProtocol, serverVersion } = runtime;
  const clients = new Map();
  if (allowed(serverProtocol)) {
    clients.set(serverProtocol, {
      protocol: serverProtocol,
      kind: 'native',
      versions: clientVersions(serverProtocol, serverVersion),
    });
  }
  for (const row of packages) {
    if (!row.effective || !allowed(row.clientProtocol) || clients.has(row.clientProtocol)) continue;
    clients.set(row.clientProtocol, {
      protocol: row.clientProtocol,
      kind: 'adapted',
      versions: clientVersions(row.clientProtocol, row.clientVersion),
    });
  }
  return [...clients.values()];
}

export function validateConfig(value) {
  if (!value || Array.isArray(value) || typeof value !== 'object' ||
      Object.keys(value).length !== 2 || typeof value.allowAnyVersion !== 'boolean' ||
      !Number.isInteger(value.minimumProtocol) || value.minimumProtocol < 1 || value.minimumProtocol > 2147483647)
    throw Object.assign(new Error('最低协议号须为 1–2147483647 的整数，且必须明确指定任意版本开关'), { status: 400 });
  return { allowAnyVersion: value.allowAnyVersion, minimumProtocol: value.minimumProtocol };
}
export function packageMatches(row, runtime) {
  return row.serverProtocol === runtime.serverProtocol && row.serverVersion === runtime.serverVersion;
}
export function decide(protocol, config, runtime, packages) {
  if (!Number.isInteger(protocol) || protocol < 1 || protocol > 2147483647) return 'invalid';
  if (config.allowAnyVersion && protocol < config.minimumProtocol) return 'below-minimum';
  if (protocol === runtime.serverProtocol) return 'native';
  if (packages.some(row => row.installed && row.enabled && row.clientProtocol === protocol && packageMatches(row, runtime))) return 'adapted';
  return config.allowAnyVersion ? 'unadapted' : 'unsupported';
}
