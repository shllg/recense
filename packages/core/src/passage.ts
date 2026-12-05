import type { PassageFingerprint } from "@recense/contract";

const baseA = 31;
const baseB = 16777619;
const hex = (word: number) => (word >>> 0).toString(16).padStart(8, "0");

export function passageFingerprint(prefix: string, quote: string, suffix: string): PassageFingerprint {
  let a = 0;
  let b = 0;
  const text = prefix + quote + suffix;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    a = (Math.imul(a, baseA) + unit) | 0;
    b = (Math.imul(b, baseB) + unit) | 0;
  }
  return { prefixLength: prefix.length, quoteLength: quote.length, suffixLength: suffix.length, hash: hex(a) + hex(b) };
}

/** Slide both polynomials over UTF-16 windows, removing the outgoing unit's contribution. */
export function findPassage(text: string, { prefixLength, quoteLength, suffixLength, hash }: PassageFingerprint) {
  const size = prefixLength + quoteLength + suffixLength;
  if (size > text.length || quoteLength < 1) return -1;
  const wantA = Number.parseInt(hash.slice(0, 8), 16) | 0;
  const wantB = Number.parseInt(hash.slice(8), 16) | 0;
  let powerA = 1;
  let powerB = 1;
  let a = 0;
  let b = 0;
  let found = -1;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    a = (Math.imul(a, baseA) + unit) | 0;
    b = (Math.imul(b, baseB) + unit) | 0;
    if (i < size) {
      powerA = Math.imul(powerA, baseA);
      powerB = Math.imul(powerB, baseB);
    } else {
      const outgoing = text.charCodeAt(i - size);
      a = (a - Math.imul(powerA, outgoing)) | 0;
      b = (b - Math.imul(powerB, outgoing)) | 0;
    }
    if (i + 1 >= size && a === wantA && b === wantB) {
      if (found >= 0) return -1;
      found = i + 1 - size + prefixLength;
    }
  }
  return found;
}
