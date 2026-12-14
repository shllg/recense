import { getFiletypeFromFileName } from "@pierre/diffs";
import { shebangLanguage } from "../../../../../packages/core/src/shebang.ts";
import type { ParsePair } from "./parse-client.ts";

export function diffLanguage({ oldFile, newFile }: ParsePair) {
  const file = newFile ?? oldFile;
  if (!file || getFiletypeFromFileName(file.name) !== "text") return;
  const extension = shebangLanguage(file.contents);
  if (extension) return getFiletypeFromFileName(`x.${extension}`);
}
