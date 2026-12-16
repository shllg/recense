import { sha256 } from "../../../../packages/core/src/passage/sha256.ts";

const storageKey = "recense.choice-key-salt.v1";
const saltHex = /^[0-9a-f]{32}$/;
let cachedSalt: Uint8Array | undefined;

function loadSalt(): Uint8Array {
  const salt = new Uint8Array(16);
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored && saltHex.test(stored)) {
      for (let i = 0; i < salt.length; i++) salt[i] = Number.parseInt(stored.slice(2 * i, 2 * i + 2), 16);
      return salt;
    }
  } catch {
    return crypto.getRandomValues(salt);
  }
  crypto.getRandomValues(salt);
  try {
    localStorage.setItem(storageKey, Array.from(salt, (byte) => byte.toString(16).padStart(2, "0")).join(""));
  } catch {
    /* Keep using this page's salt when storage is unavailable. */
  }
  return salt;
}

// Hash the browser's salt followed by little-endian UTF-16 code units to preserve lone surrogates.
export function nameDigest(text: string): string {
  cachedSalt ??= loadSalt();
  const bytes = new Uint8Array(cachedSalt.length + 2 * text.length);
  bytes.set(cachedSalt);
  const view = new DataView(bytes.buffer, cachedSalt.length);
  for (let i = 0; i < text.length; i++) view.setUint16(2 * i, text.charCodeAt(i), true);
  return sha256(bytes);
}
