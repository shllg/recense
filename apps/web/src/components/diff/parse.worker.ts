import { getFiletypeFromFileName, parseDiffFromFile } from "@pierre/diffs";
import { shebangLanguage } from "../../../../../packages/core/src/shebang.ts";
import type { ParsePair } from "./parse-client.ts";

export function parsePair({ oldFile, newFile }: ParsePair) {
  const file = newFile ?? oldFile;
  const extension = file && getFiletypeFromFileName(file.name) === "text" && shebangLanguage(file.contents);
  if (!extension) return parseDiffFromFile(oldFile, newFile);

  const lang = getFiletypeFromFileName(`x.${extension}`);
  // The library applies an explicit language to both sides of a rename.
  const oldLang = oldFile ? getFiletypeFromFileName(oldFile.name) : "text";
  if (oldLang !== "text" && oldLang !== lang) return parseDiffFromFile(oldFile, newFile);
  return parseDiffFromFile(oldFile && { ...oldFile, lang }, newFile && { ...newFile, lang });
}
// The exported pure entry point lets tests inject synchronous parsing.
if (typeof document === "undefined") {
  self.onmessage = ({ data }: MessageEvent<ParsePair>) => {
    try {
      self.postMessage({ fileDiff: parsePair(data) });
    } catch {
      self.postMessage({ error: true });
    }
  };
}
