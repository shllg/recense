import { expect, it } from "vitest";
import { parsePair } from "./parse.worker.ts";

it.each([
  ["ruby", "ruby"],
  ["bash", "zsh"],
  ["python3", "python"],
  ["node", "javascript"],
])("parses an extensionless %s script as %s", (interpreter, language) => {
  const newFile = { name: "bin/hello", contents: `#!/usr/bin/env ${interpreter}\n` };
  expect(parsePair({ oldFile: null, newFile }).lang).toBe(language);
});

it("uses the new shebang for a change and the old shebang for a deletion, preserving both inputs", () => {
  const oldFile = Object.freeze({ name: "bin/hello", contents: "#!/bin/ruby\n" });
  const newFile = Object.freeze({ name: "bin/hello", contents: "#!/bin/node\n" });
  expect(parsePair({ oldFile, newFile }).lang).toBe("javascript");
  expect(parsePair({ oldFile, newFile: null }).lang).toBe("ruby");
});

it.each([
  ["hello.py", "print(42)\n", undefined],
  ["hello.rb", "puts 42\n", "ruby"],
  ["bin/hello", "puts 42\n", "ruby"],
])("respects the old name %s when the new shebang selects Ruby", (name, contents, language) => {
  const oldFile = { name, contents };
  const newFile = { name: "bin/hello", contents: "#!/usr/bin/env ruby\nputs 42\n" };
  expect(parsePair({ oldFile, newFile }).lang).toBe(language);
});

it.each([
  ["hello.rb", "#!/bin/sh\n"],
  ["hello.ts", "#!/bin/sh\n"],
  ["bin/hello", "plain text\n"],
])("leaves the language unset for %s when its new side needs no override", (name, contents) => {
  const oldFile = { name: "bin/hello", contents: "#!/bin/ruby\n" };
  expect(parsePair({ oldFile, newFile: { name, contents } }).lang).toBeUndefined();
});
