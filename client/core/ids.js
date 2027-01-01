/**
 * 操作 ID 与界面键值的唯一来源。
 *
 * `crypto.randomUUID` 只在安全上下文（HTTPS / localhost）里存在，面板通过局域网 IP 的普通
 * HTTP 打开时它是 undefined，而 `crypto.getRandomValues` 仍然可用。这里统一退化到 v4 随机串，
 * GitHub 上常见的那种 `crypto.randomUUID is not a function` 就是漏了这一层。
 *
 * 不允许退到 Math.random：这个值会被游戏服当作幂等请求 ID 使用，必须是真随机。
 */
function formatV4(bytes) {
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 36 字符 v4 形式；后端要求请求 ID 长度在 16–100 之间。 */
export function randomId(cryptoProvider = globalThis.crypto) {
  if (typeof cryptoProvider?.randomUUID === "function")
    return cryptoProvider.randomUUID();
  if (typeof cryptoProvider?.getRandomValues !== "function") {
    throw new Error(
      "当前浏览器不支持安全随机数；请使用现代浏览器，或通过 HTTPS / localhost 访问面板",
    );
  }
  return formatV4(cryptoProvider.getRandomValues(new Uint8Array(16)));
}
