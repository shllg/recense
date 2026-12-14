import { expect, it } from "vitest";
import { shebangLanguage } from "./shebang.ts";

it.each([
  ["#!/usr/bin/env ruby", "rb"],
  ["#!/usr/bin/env -S -u RUBYOPT ruby", "rb"],
  ["#!/usr/bin/env -C /tmp node", "js"],
  ["#!/usr/bin/env --unset=X python3", "py"],
  ["#!/usr/bin/env -i bash", "sh"],
  ["#!/usr/bin/ruby", "rb"],
  ["#! /bin/sh", "sh"],
  ["#!/bin/bash -e", "sh"],
  ["#!\t/usr/bin/env zsh\r\necho hi", "sh"],
  ["#!/usr/bin/python", "py"],
  ["#!/usr/bin/env python2", "py"],
  ["#!/usr/bin/python3", "py"],
  ["#!/usr/bin/env -S MODE=test /opt/bin/python3.12 -u", "py"],
  ["#!/usr/bin/env -S node --flag", "js"],
  ["#!/opt/bin/nodejs", "js"],
])("recognizes %j", (text, language) => {
  expect(shebangLanguage(text)).toBe(language);
});

it.each([
  "#!/bin/perl ruby",
  "#!/usr/bin/env -S -u ruby perl",
  "#!/usr/bin/env python3x12",
  "#!/usr/bin/env -S MODE=ruby",
  "#!/usr/bin/env\nruby",
  "puts 42",
  " #!/usr/bin/ruby",
  "\n#!/usr/bin/ruby",
])("returns no language for %j", (text) => {
  expect(shebangLanguage(text)).toBeUndefined();
});

it("limits the first line to 256 characters, excluding its line ending", () => {
  const line = "#!/bin/ruby".padEnd(256);
  expect(shebangLanguage(`${line}\r\n${"x".repeat(300)}`)).toBe("rb");
  expect(shebangLanguage(`${line} \n`)).toBeUndefined();
  expect(shebangLanguage(line.padEnd(1000))).toBeUndefined();
});
