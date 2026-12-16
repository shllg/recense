import { nameDigest } from "./sha256.ts";
import { shortestUniquePrefixes } from "./shortest-unique-prefixes.ts";

const plainAscii = /^[\x21-\x7e]+(?: [\x21-\x7e]+)*$/;
const keyedEnding = /(?<![A-Za-z0-9])key[\s\p{P}]*[0-9a-f]{7,64}[\s\p{P}]*$/iu;

export function needsKey(name: string): boolean {
  return !plainAscii.test(name) || keyedEnding.test(name);
}

export const DIGEST_GENERATION_SIZE = 20_000;
let current = new Map<string, string>();
let previous = new Map<string, string>();

function cachedDigest(name: string): string {
  const cached = current.get(name);
  if (cached !== undefined) return cached;
  const digest = previous.get(name) ?? nameDigest(name);
  if (current.size === DIGEST_GENERATION_SIZE) {
    previous = current;
    current = new Map();
  }
  current.set(name, digest);
  return digest;
}

export function lookAlikeKeys(names: Iterable<string>): Map<string, string> {
  const digests = new Map<string, string>();
  for (const name of new Set(names)) {
    if (needsKey(name)) digests.set(name, cachedDigest(name));
  }
  const prefixes = shortestUniquePrefixes([...digests.values()], 7);
  return new Map(Array.from(digests, ([name, digest]) => [name, prefixes.get(digest) ?? digest]));
}
