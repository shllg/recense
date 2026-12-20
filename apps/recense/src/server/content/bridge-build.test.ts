import { readFile } from "node:fs/promises";
import { matchesGlob } from "node:path";
import { Script } from "node:vm";
import { LIMITS } from "@recense/contract";
import { FRAME_LIMITS } from "@recense/contract/rules";
import { expect, test } from "vitest";
import {
  TERM_LOOKUP_STEPS,
  TERM_MATCH_STEP_BUDGET,
  TERM_SEGMENT_FIXED_STEPS,
  TERM_SEGMENT_STEPS,
} from "../../../../../packages/core/src/render/doc-terms.ts";
import { buildBridge, checkBridge, generatedBridge, regenerateBridge } from "../../../build-bridge.ts";
import { BRIDGE_SOURCE } from "./bridge.gen.ts";

test("the content path serves exactly the current self-contained strict bridge", async () => {
  const { generated, source, inputs, outputImports } = await buildBridge();
  for (const root of ["/", "/src/", "/recense/", "/content/"])
    expect(() => checkBridge(source, inputs, outputImports, root), root).not.toThrow();
  const hint = `Regenerate with ${regenerateBridge}`;
  expect(source === BRIDGE_SOURCE, hint).toBe(true);
  expect(generated === (await readFile(generatedBridge, "utf8")), hint).toBe(true);
  expect(source.startsWith('"use strict";'), hint).toBe(true);
  const expression = source.slice('"use strict";'.length).trim();
  expect(expression.startsWith("(() => {"), hint).toBe(true);
  expect(expression.endsWith("})();"), hint).toBe(true);
  expect(expression.match(/^\(\(\) => \{/gm), hint).toHaveLength(1);
  // A second statement anywhere outside the IIFE cannot parse inside these parentheses.
  expect(() => new Script(`(${expression.slice(0, -1)})`), hint).not.toThrow();
  const sharedInputs = inputs.filter((input) => !input.startsWith("apps/recense/src/server/content/bridge/"));
  expect(sharedInputs.sort(), hint).toEqual(
    [
      ...[
        "clean-doc-title",
        "count",
        "diagrams",
        "frame-limits",
        "frame-rules",
        "path-rules",
        "theme-rules",
        "glossary-form",
        "issue-refs",
        "rules",
        "url-rules",
      ].map((name) => `packages/contract/src/${name}.ts`),
      ...[
        "clean-doc-title",
        "hover-card",
        "html-rules",
        "links",
        "passage/passage",
        "passage/sha256",
        "render/doc-terms",
        "render/glossary-definition",
        "render/glossary-rules",
        "render/issue-reference",
        "render/pdf-card",
        "render/phrasing",
      ].map((name) => `packages/core/src/${name}.ts`),
    ].sort(),
  );
});

test("every bridge input is covered by the content-isolation or API rule paths", async () => {
  const globs: string[] = [];
  for (const rule of ["content-isolation", "api-and-auth"]) {
    const file = new URL(`../../../../../.claude/rules/${rule}.md`, import.meta.url);
    const lines = (await readFile(file, "utf8")).split(/\r?\n/);
    expect(lines[0], rule).toBe("---");
    const end = lines.indexOf("---", 1);
    expect(end, rule).toBeGreaterThan(0);
    const frontmatter = lines.slice(1, end);
    const start = frontmatter.indexOf("paths:");
    expect(start, rule).toBeGreaterThanOrEqual(0);
    for (const line of frontmatter.slice(start + 1)) {
      const glob = /^\s+- "([^"]+)"$/.exec(line)?.[1];
      if (!glob) break;
      globs.push(glob);
    }
  }
  const { inputs } = await buildBridge();
  for (const input of inputs) {
    expect(
      globs.some((glob) => matchesGlob(input, glob)),
      `Add ${input} to the content-isolation rule's paths`,
    ).toBe(true);
  }
});

test("the bridge build rejects an absolute path to a bundled input", () => {
  const input = "packages/core/src/links.ts";
  expect(() => checkBridge(`// /src/${input}`, [input], [], "/src/")).toThrow(/absolute checkout path/);
});

test("the bridge build rejects a node_modules input", () => {
  expect(() => checkBridge("void 0;", ["apps/recense/node_modules/example/index.js"], [], "/src/")).toThrow(
    /Unexpected HTML bridge dependency/,
  );
});

test.each(["</script>", "import", '"<!--"', '"<ScRiPt"'])("the bridge build rejects %s in the output", (source) => {
  expect(() => checkBridge(source, [], [], "/src/")).toThrow(/unsafe script boundary or import/);
});

test.each([true, false])("the bridge build rejects a metafile output import (external=%s)", (external) => {
  expect(() =>
    checkBridge('__require("example");', [], [{ path: "example", kind: "require-call", external }], "/src/"),
  ).toThrow("Unexpected HTML bridge output import: example");
});

test("the bridge bundles exactly the limits it reads, with their contract values", () => {
  expect(FRAME_LIMITS).toEqual({
    commentHintChars: 200,
    filesPerRevision: 10000,
    glossaryAliases: 8,
    glossaryDefinitionChars: 2000,
    glossaryTermChars: 100,
    glossaryTerms: 50,
    headingsPerDoc: 1024,
    headingTextChars: 200,
    htmlPartsPerDoc: 10000,
    pathChars: 4096,
    prefixSuffixChars: 32,
    quoteChars: 2000,
    rectPx: 1_000_000,
    resourcesPerRevision: 50,
    titleChars: 200,
  });
  expect(LIMITS).toMatchObject(FRAME_LIMITS);
  for (const [name, value] of Object.entries(FRAME_LIMITS))
    expect(Number(new RegExp(`\\b${name}: ([\\de]+)\\b`).exec(BRIDGE_SOURCE)?.[1]), name).toBe(value);
  for (const name of Object.keys(LIMITS))
    if (!Object.hasOwn(FRAME_LIMITS, name)) expect(BRIDGE_SOURCE, name).not.toMatch(new RegExp(`\\b${name}\\b`));
});

test("the bundled glossary rules keep the original charges and Unicode folds", () => {
  const charges = {
    TERM_MATCH_STEP_BUDGET,
    TERM_SEGMENT_STEPS,
    TERM_SEGMENT_FIXED_STEPS,
    TERM_LOOKUP_STEPS,
  };
  expect(Object.values(charges)).toEqual([10000000, 32, 256, 32]);
  for (const [name, value] of Object.entries(charges))
    expect(Number(new RegExp(`var ${name} = ([\\de]+);`).exec(BRIDGE_SOURCE)?.[1])).toBe(value);
  const folds = BRIDGE_SOURCE.match(/var foldExceptions = .*?new Map\((\[[^;]+\])\);/);
  expect(JSON.parse(folds?.[1]?.replace(/,\s*]/g, "]") ?? "null")).toEqual([
    [0x131, 0x131],
    [0x1fd3, 0x390],
    [0x1fe3, 0x3b0],
    [0xfb05, 0xfb06],
  ]);
});
