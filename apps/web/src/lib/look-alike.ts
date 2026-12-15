import { sha256Hex } from "./sha256.ts";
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
  "\u0406": "l", // cyrillic capital letter byelorussian-ukrainian i
  "\u04c0": "l", // cyrillic letter palochka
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
  "\u0399": "l", // greek capital letter iota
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
  "\u0570": "h", // armenian small letter ho
  "\u0578": "n", // armenian small letter vo
  "\u0585": "o", // armenian small letter oh
  "\u057d": "u", // armenian small letter seh
  "\u0251": "a", // latin small letter alpha
  "\u0261": "g", // latin small letter script g
  "\u0131": "i", // latin small letter dotless i
  "\u0237": "j", // latin small letter dotless j
  "\u01c0": "l", // latin letter dental click
  I: "l", // latin capital letter i
};

function prototypeFor(letter: string): string {
  return prototypes[letter] ?? letter;
}

export function lookAlikeForm(name: string): string {
  return name
    .replace(/./gu, prototypeFor)
    .normalize("NFKD")
    .replace(/[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}]/gu, "")
    .replace(/./gu, prototypeFor)
    .replace(/[\s\u2800]+/gu, " ")
    .trim();
}

export function lookAlikeKeys(names: Iterable<string>): Map<string, string> {
  const firstByForm = new Map<string, string>();
  const needsKey = new Set<string>();
  for (const name of new Set(names)) {
    const form = lookAlikeForm(name);
    const first = firstByForm.get(form);
    if (first === undefined) {
      firstByForm.set(form, name);
    } else {
      needsKey.add(first);
      needsKey.add(name);
    }
    if (/\p{Bidi_Control}/u.test(name)) needsKey.add(name);
  }
  const hashes = Array.from(needsKey, (name) => [name, sha256Hex(name)] as const);
  const prefixes = shortestUniquePrefixes(
    hashes.map(([, hash]) => hash),
    7,
  );
  return new Map(hashes.map(([name, hash]) => [name, prefixes.get(hash) ?? hash]));
}
