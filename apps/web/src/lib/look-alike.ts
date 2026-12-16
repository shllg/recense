import { nameDigest } from "./sha256.ts";
import { shortestUniquePrefixes } from "./shortest-unique-prefixes.ts";

const prototypes: Readonly<Record<string, string>> = {
  "\u0430": "a", // cyrillic small letter a
  "\u0441": "c", // cyrillic small letter es
  "\u0501": "d", // cyrillic small letter komi de
  "\u0435": "e", // cyrillic small letter ie
  "\u04bb": "h", // cyrillic small letter shha
  "\u0456": "i", // cyrillic small letter byelorussian-ukrainian i
  "\u0458": "j", // cyrillic small letter je
  "\u04cf": "l", // cyrillic small letter palochka
  "\u043e": "o", // cyrillic small letter o
  "\u0440": "p", // cyrillic small letter er
  "\u051b": "q", // cyrillic small letter qa
  "\u0433": "r", // cyrillic small letter ghe
  "\u0455": "s", // cyrillic small letter dze
  "\u051d": "w", // cyrillic small letter we
  "\u0445": "x", // cyrillic small letter ha
  "\u0443": "y", // cyrillic small letter u
  "\u04af": "y", // cyrillic small letter straight u
  "\u0410": "A", // cyrillic capital letter a
  "\u0412": "B", // cyrillic capital letter ve
  "\u0421": "C", // cyrillic capital letter es
  "\u0500": "D", // cyrillic capital letter komi de
  "\u0415": "E", // cyrillic capital letter ie
  "\u041d": "H", // cyrillic capital letter en
  "\u0406": "I", // cyrillic capital letter byelorussian-ukrainian i
  "\u04c0": "I", // cyrillic letter palochka
  "\u0408": "J", // cyrillic capital letter je
  "\u041a": "K", // cyrillic capital letter ka
  "\u041c": "M", // cyrillic capital letter em
  "\u041e": "O", // cyrillic capital letter o
  "\u0420": "P", // cyrillic capital letter er
  "\u051a": "Q", // cyrillic capital letter qa
  "\u0405": "S", // cyrillic capital letter dze
  "\u0422": "T", // cyrillic capital letter te
  "\u051c": "W", // cyrillic capital letter we
  "\u0425": "X", // cyrillic capital letter ha
  "\u0423": "Y", // cyrillic capital letter u
  "\u04ae": "Y", // cyrillic capital letter straight u
  "\u03b1": "a", // greek small letter alpha
  "\u03f2": "c", // greek lunate sigma symbol
  "\u03b9": "i", // greek small letter iota
  "\u03f3": "j", // greek letter yot
  "\u03bf": "o", // greek small letter omicron
  "\u03c1": "p", // greek small letter rho
  "\u03c5": "u", // greek small letter upsilon
  "\u03bd": "v", // greek small letter nu
  "\u03b3": "y", // greek small letter gamma
  "\u0391": "A", // greek capital letter alpha
  "\u0392": "B", // greek capital letter beta
  "\u03f9": "C", // greek capital lunate sigma symbol
  "\u0395": "E", // greek capital letter epsilon
  "\u0397": "H", // greek capital letter eta
  "\u0399": "I", // greek capital letter iota
  "\u037f": "J", // greek capital letter yot
  "\u039a": "K", // greek capital letter kappa
  "\u039c": "M", // greek capital letter mu
  "\u039d": "N", // greek capital letter nu
  "\u039f": "O", // greek capital letter omicron
  "\u03a1": "P", // greek capital letter rho
  "\u03a4": "T", // greek capital letter tau
  "\u03a7": "X", // greek capital letter chi
  "\u03a5": "Y", // greek capital letter upsilon
  "\u0396": "Z", // greek capital letter zeta
  "\u2c9f": "o", // coptic small letter o
  "\u0570": "h", // armenian small letter ho
  "\u0578": "n", // armenian small letter vo
  "\u0585": "o", // armenian small letter oh
  "\u057d": "u", // armenian small letter seh
  "\u0561": "w", // armenian small letter ayb
  "\u0555": "O", // armenian capital letter oh
  "\u054f": "S", // armenian capital letter tiwn
  "\u0251": "a", // latin small letter alpha
  "\u0261": "g", // latin small letter script g
  "\u0269": "i", // latin small letter iota
  "\u01c0": "l", // latin letter dental click
};

const invalidCharacter = /[\p{Cs}\ufffd]/u;
const hiddenCharacter = /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}]/u;
const emojiJoiner = /(?<=\p{Extended_Pictographic}[\ufe0f\u{1f3fb}-\u{1f3ff}]?)\u200d(?=\p{Extended_Pictographic})/gu;
const emojiPresentation = /(?<=\p{Extended_Pictographic}[\u{1f3fb}-\u{1f3ff}]?)[\ufe0e\ufe0f]/gu;
const unusualSpacing = /[^\S ]|\u2800| {2}|^ | $/u;
const ligature = /[\ufb00-\ufb06]/u;
const keyedEnding = /key[\s\p{P}]*[0-9a-f]{7,64}[\s\p{P}]*$/iu;
const words = /[\p{L}\p{M}\p{N}]+/gu;
const letter = /\p{L}/u;
const asciiLetter = /[A-Za-z]/;
const asciiAlphanumeric = /[A-Za-z0-9]/;
const lookAlikeDigit = /(?![0-9\uff10-\uff19])\p{Nd}/u;
const mixedWordScripts =
  /[\p{Script=Latin}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;
const latinLookAlike = /(?=\p{Script=Latin})[\u01c0-\u01c3\u0250-\u02af\u1d00-\u1dbf\ua720-\ua7ff\uab30-\uab6f]/u;

export function needsKey(name: string): boolean {
  if (name !== name.normalize("NFC") || invalidCharacter.test(name) || unusualSpacing.test(name)) return true;
  if (hiddenCharacter.test(name) && hiddenCharacter.test(name.replace(emojiJoiner, "").replace(emojiPresentation, "")))
    return true;
  if (ligature.test(name) || keyedEnding.test(name)) return true;

  let hasTableLetter = false;
  let allLettersResembleAscii = true;
  for (const [word] of name.matchAll(words)) {
    if (lookAlikeDigit.test(word) && asciiAlphanumeric.test(word)) return true;
    const hasAscii = asciiLetter.test(word);
    for (const char of word) {
      if (asciiLetter.test(char) || !letter.test(char)) continue;
      if (hasAscii && (!mixedWordScripts.test(char) || latinLookAlike.test(char))) return true;
      if (Object.hasOwn(prototypes, char)) hasTableLetter = true;
      else allLettersResembleAscii = false;
    }
  }
  return hasTableLetter && allLettersResembleAscii;
}

type CachedName = {
  name: string;
  form: string | null; // Only names that are plain on their own have a comparison form.
  digest: string | null;
};

const nameCache = new Map<string, CachedName>();

function cachedName(name: string): CachedName {
  const cached = nameCache.get(name);
  if (cached !== undefined) return cached;
  const form = needsKey(name) ? null : Array.from(name, (char) => prototypes[char] ?? char).join("");
  const entry = { name, form, digest: null };
  nameCache.set(name, entry);
  if (nameCache.size > 10_000) nameCache.clear();
  return entry;
}

export function lookAlikeKeys(names: Iterable<string>): Map<string, string> {
  const entries = Array.from(new Set(names), cachedName);
  const formCounts = new Map<string, number>();
  for (const { form } of entries) {
    if (form !== null) formCounts.set(form, (formCounts.get(form) ?? 0) + 1);
  }
  const digests = new Map<string, string>();
  for (const entry of entries) {
    if (entry.form !== null && formCounts.get(entry.form) === 1) continue;
    entry.digest ??= nameDigest(entry.name);
    digests.set(entry.name, entry.digest);
  }
  const prefixes = shortestUniquePrefixes([...digests.values()], 7);
  return new Map(Array.from(digests, ([name, digest]) => [name, prefixes.get(digest) ?? digest]));
}
