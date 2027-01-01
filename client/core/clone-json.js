// Panel API responses and configuration drafts are JSON, including Vue proxies.
export function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}
