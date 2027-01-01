function binary(bytes) {
  let result = "";
  for (const byte of bytes) result += String.fromCharCode(byte);
  return result;
}

/** Keep RSA-OAEP/SHA-256 login compatible with ordinary HTTP origins. */
export async function encryptLoginPassword(
  publicKey,
  password,
  cryptoProvider = globalThis.crypto,
) {
  const bytes = new TextEncoder().encode(password);
  if (cryptoProvider?.subtle?.importKey && cryptoProvider.subtle.encrypt) {
    const pem = publicKey.replace(/-----[^-]+-----|\s/g, "");
    const key = await cryptoProvider.subtle.importKey(
      "spki",
      Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
      { name: "RSA-OAEP", hash: "SHA-256" },
      false,
      ["encrypt"],
    );
    const encrypted = await cryptoProvider.subtle.encrypt(
      { name: "RSA-OAEP" },
      key,
      bytes,
    );
    return btoa(binary(new Uint8Array(encrypted)));
  }

  // HTTP LAN/IP origins lack SubtleCrypto, but expose secure getRandomValues.
  // Never use Math.random or send a plaintext-password login as a fallback.
  if (typeof cryptoProvider?.getRandomValues !== "function") {
    throw new Error(
      "当前浏览器不支持安全随机数，无法加密登录密码。请使用现代浏览器或通过 HTTPS / localhost 访问。",
    );
  }
  const { default: forge } = await import("node-forge");
  const seed = cryptoProvider.getRandomValues(new Uint8Array(32));
  const key = forge.pki.publicKeyFromPem(publicKey);
  const encrypted = key.encrypt(binary(bytes), "RSA-OAEP", {
    md: forge.md.sha256.create(),
    mgf1: { md: forge.md.sha256.create() },
    seed: binary(seed),
  });
  return btoa(encrypted);
}
