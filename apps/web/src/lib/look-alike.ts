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
  "\u02bc": "\u2019", // modifier letter apostrophe
  "\u0661": "l", // arabic-indic digit one
  "\u06f1": "l", // extended arabic-indic digit one
  "\u0665": "o", // arabic-indic digit five
  "\u06f5": "o", // extended arabic-indic digit five
  "\u0966": "o", // devanagari digit zero
  "\u09e6": "o", // bengali digit zero
  "\u0a66": "o", // gurmukhi digit zero
  "\u0ae6": "o", // gujarati digit zero
  "\u0b66": "o", // oriya digit zero
  "\u0be6": "o", // tamil digit zero
  "\u0c66": "o", // telugu digit zero
  "\u0ce6": "o", // kannada digit zero
  "\u0d66": "o", // malayalam digit zero
  "\u0e50": "o", // thai digit zero
  "\u0ed0": "o", // lao digit zero
  "\u1040": "o", // myanmar digit zero
};

// Keep visibly distinct compatibility forms when comparing names.
const enclosedOrSquared = /[\u2460-\u24ff\u2776-\u2793\u3248-\u325f\u3280-\u32bf\u3300-\u33ff\u{1f100}-\u{1f1ff}]/u;
const superSubOrFraction =
  /[\u00aa\u00b2\u00b3\u00b9\u00ba\u00bc-\u00be\u1d2c-\u1d6a\u1d9b-\u1dbf\u2070-\u209f\u2150-\u215f]/u;
const widthOrVerticalForm = /[\ufe10-\ufe1f\ufe30-\ufe6f\uff00-\uffef]/u;

function foldChar(char: string): string {
  const mapped = prototypes[char];
  if (mapped !== undefined) return mapped;
  if (enclosedOrSquared.test(char) || superSubOrFraction.test(char) || widthOrVerticalForm.test(char)) return char;
  return char.normalize("NFKC");
}

const invalidCharacter = /[\p{Cs}\ufffd]/u;
const hiddenCharacters = /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}]/gu;
const emojiJoiner = /(?<=\p{Extended_Pictographic}[\ufe0f\u{1f3fb}-\u{1f3ff}]?)\u200d(?=\p{Extended_Pictographic})/gu;
const emojiPresentation = /(?<=\p{Extended_Pictographic}[\u{1f3fb}-\u{1f3ff}]?)[\ufe0e\ufe0f]/gu;
const keycapPresentation = /(?<=[0-9#*])\ufe0f(?=\u20e3)/gu;
const markedDotlessLetter = /[\u0131\u0237](?=\p{M})/gu;
const unusualSpacing = /[^\S ]|\u2800| {2}|^ | $/u;
const ligature = /[\ufb00-\ufb06]/u;
const keyedEnding = /(?<![\p{L}\p{N}])key[\s\p{P}]*[0-9a-f]{7,64}[\s\p{P}]*$/iu;
const words = /[\p{L}\p{M}\p{N}]+/gu;
const letterOrNumber = /[\p{L}\p{N}]/u;
const asciiAlphanumeric = /[A-Za-z0-9]/;
const asciiAlphanumericsOnly = /^[A-Za-z0-9]+$/;

function stripEmojiJoiners(name: string): string {
  return name.replace(emojiJoiner, "").replace(emojiPresentation, "").replace(keycapPresentation, "");
}

function plainForm(name: string): string {
  const letters = stripEmojiJoiners(name.normalize("NFD")).replace(markedDotlessLetter, (c) =>
    c === "\u0131" ? "i" : "j",
  );
  return Array.from(letters, foldChar).join("").replaceAll("I", "l").normalize("NFD");
}

export function needsKey(name: string): boolean {
  if (name !== name.normalize("NFC") || invalidCharacter.test(name) || unusualSpacing.test(name)) return true;
  if (stripEmojiJoiners(name).search(hiddenCharacters) !== -1) return true;
  if (ligature.test(name) || keyedEnding.test(name.normalize("NFKC").replace(hiddenCharacters, ""))) return true;

  let hasFoldedAlphanumeric = false;
  let allAlphanumericsResembleAscii = true;
  for (const [word] of name.matchAll(words)) {
    const hasAscii = asciiAlphanumeric.test(word);
    for (const char of word) {
      if (asciiAlphanumeric.test(char)) continue;
      const folded = foldChar(char);
      const foldsToAscii = folded !== char && asciiAlphanumericsOnly.test(folded);
      if (hasAscii && (foldsToAscii || folded === "\u2019")) return true;
      if (!letterOrNumber.test(char)) continue;
      if (foldsToAscii) hasFoldedAlphanumeric = true;
      else allAlphanumericsResembleAscii = false;
    }
  }
  return hasFoldedAlphanumeric && allAlphanumericsResembleAscii;
}

type CachedName = {
  name: string;
  form: string | null; // Only names that are plain on their own have a comparison form.
  digest: string | null;
};

const nameCache = new Map<string, CachedName>();
let largestUniqueCount = 0;

function cachedName(name: string): CachedName {
  const cached = nameCache.get(name);
  if (cached !== undefined) return cached;
  const form = needsKey(name) ? null : plainForm(name);
  const entry = { name, form, digest: null };
  nameCache.set(name, entry);
  return entry;
}

export function lookAlikeKeys(names: Iterable<string>): Map<string, string> {
  const unique = new Set(names);
  largestUniqueCount = Math.max(largestUniqueCount, unique.size);
  if (nameCache.size + unique.size > Math.max(10_000, 2 * largestUniqueCount)) nameCache.clear();
  const entries = Array.from(unique, cachedName);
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
