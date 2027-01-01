export const isPlainVisible = (value: string): boolean => value.trim() !== "" && !/[\p{Cc}\p{Cf}]/u.test(value);

/** Writeup areas and pin notes also exclude line separators and blank filler characters. */
export const isPlainWriteupLine = (text: string): boolean =>
  text.isWellFormed() && isPlainVisible(text) && !/[\u2028\u2029\u115f\u1160\u3164\uffa0\u2800]/u.test(text);

export function hasHiddenCharacters(text: string): boolean {
  // Match tabs, text and emoji variation selectors, keycap selectors and emoji zero-width
  // joiners in their original context so a repeated selector or joiner cannot disappear.
  const allowed =
    /\t|(?<=\p{Extended_Pictographic})[\ufe0e\ufe0f]|(?<=[0-9#*])\ufe0f(?=\u20e3)|(?<=\p{Extended_Pictographic}|\p{Emoji_Modifier}|\ufe0f)\u200d(?=\p{Extended_Pictographic})/gu;
  // Also exclude line and paragraph separators, braille blank, Egyptian hieroglyph full and half
  // blanks, Khitan small script filler, null notehead and object replacement.
  return /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800\u{13441}\u{13442}\u{16fe4}\u{1d159}\ufffc]/u.test(
    text.replace(allowed, ""),
  );
}
