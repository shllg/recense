export const isPlainVisible = (value: string): boolean => value.trim() !== "" && !/[\p{Cc}\p{Cf}]/u.test(value);

/** Writeup areas and pin notes also exclude line separators and blank filler characters. */
export const isPlainWriteupLine = (text: string): boolean =>
  text.isWellFormed() && isPlainVisible(text) && !/[\u2028\u2029\u115f\u1160\u3164\uffa0\u2800]/u.test(text);
