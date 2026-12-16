import { sha256 } from "../../../../packages/core/src/passage/sha256.ts";

// Hash UTF-16 code units in little-endian order to preserve lone surrogates.
export function nameDigest(text: string): string {
  const bytes = new Uint8Array(2 * text.length);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < text.length; i++) view.setUint16(2 * i, text.charCodeAt(i), true);
  return sha256(bytes);
}
