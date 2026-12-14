import { getFiletypeFromFileName } from "@pierre/diffs";
import { expect, it } from "vitest";
import { diffLanguage } from "./diff-language.ts";

it.each([
  ["ruby", "rb"],
  ["bash", "sh"],
  ["python3", "py"],
  ["node", "js"],
])("highlights an extensionless %s script like its named counterpart", (interpreter, extension) => {
  const file = { name: "bin/hello", contents: `#!/usr/bin/env ${interpreter}\n` };
  expect(diffLanguage({ newFile: file, oldFile: null })).toBe(getFiletypeFromFileName(`hello.${extension}`));
});

it("uses the old side for a deletion and the new side whenever present", () => {
  const oldFile = { name: "bin/hello", contents: "#!/bin/ruby\n" };
  expect(diffLanguage({ oldFile, newFile: null })).toBe("ruby");
  expect(diffLanguage({ oldFile, newFile: { ...oldFile, contents: "plain text" } })).toBeUndefined();
  expect(diffLanguage({ oldFile, newFile: { name: "hello.rb", contents: "#!/bin/sh" } })).toBeUndefined();
});
