// Only editable leaves are sent back; redacted secrets and schema are never saved.
export function editableUpdates(config) {
  const paths = [
    "adapters.legacy-http.enabled",
    "adapters.legacy-http.groupWhitelist",
    "adapters.legacy-http.rateLimit.perMinute",
    "binding.allowSelfRegister",
    "binding.requireOnlineForBind",
    "binding.defaultServerId",
    "snapshot.pushOnChange",
    "snapshot.pushOnServerConnect",
    "snapshot.reconcileIntervalMs",
  ];
  const updates = {};
  for (const path of paths) {
    let value = config;
    for (const key of path.split(".")) value = value?.[key];
    if (value !== undefined) updates[path] = value;
  }
  for (const [server, flags] of Object.entries(config.servers || {}))
    for (const flag of ["syncCredentials", "kickDuplicate"])
      if (typeof flags[flag] === "boolean")
        updates[`servers.${server}.${flag}`] = flags[flag];
  return updates;
}
