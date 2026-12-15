import { sha256 } from "../../../../packages/core/src/passage/sha256.ts";

const encoder = new TextEncoder();

export function sha256Hex(text: string): string {
  return sha256(encoder.encode(text));
}
