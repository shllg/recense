import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "..", "..", "..");
const wtDir = join(root, "bin", "lib", "wt");
// Guard the module split from PR #442.
const MAX_MODULE_LINES = 1_000;

function modules(dir: string): string[] {
  const files: string[] = [];
  function walk(folder: string) {
    for (const entry of readdirSync(join(dir, folder), { withFileTypes: true })) {
      const file = posix.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && !entry.name.startsWith(".")) walk(file);
      } else if (entry.isFile() && /\.(?:[cm]?[jt]s)$/.test(file)) {
        files.push(file);
      }
    }
  }
  walk("");
  return files.sort();
}

type EdgeKind = "static" | "dynamic" | "computed";

function importsOf(dir: string, file: string, known = new Set(modules(dir))): Map<string, EdgeKind> {
  const source = readFileSync(join(dir, file), "utf8");
  const edges = new Map<string, EdgeKind>();
  function collect(text: string, pattern: RegExp, kind: EdgeKind) {
    for (const match of text.matchAll(pattern)) {
      const specifier = match[1]?.slice(1, -1);
      if (!specifier || posix.isAbsolute(specifier) || specifier.includes(":")) continue;
      if (kind !== "computed" && !specifier.startsWith("./") && !specifier.startsWith("../")) continue;
      const target = posix.join(posix.dirname(file), specifier);
      if (known.has(target) && !edges.has(target)) edges.set(target, kind);
    }
  }
  const quoted = /"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'/;
  const trivia = /\s|\/\/.*$|\/\*(?:[^*]|\*(?!\/))*\*\//;
  const bindingPart = String.raw`[\w$,*]|${trivia.source}`;
  const namedBindings = String.raw`\{(?:${bindingPart}|${quoted.source})*\}`;
  const quotedAlias = String.raw`\bas(?:${trivia.source})*(?:${quoted.source})`;
  const clause = `(?:${bindingPart}|${namedBindings}|${quotedAlias})+?`;
  const staticImport = new RegExp(String.raw`^(?:import|export)\s+(?:${clause}\bfrom\s*)?(${quoted.source})`, "gm");
  const plainTemplate = /`(?:\\[\s\S]|[^`\\$]|\$(?!\{))*`/;
  const literal = `(${quoted.source}|${plainTemplate.source})`;
  const literalImport = new RegExp(String.raw`\bimport\(\s*${literal}\s*[,)]`, "g");
  collect(source, staticImport, "static");
  collect(source, literalImport, "dynamic");
  const remaining = source.replace(staticImport, "\n").replace(literalImport, "\n");
  if (/\bimport\(/.test(remaining)) {
    // Path-based loaders can use any remaining literal ending in a module extension and its closing quote.
    collect(remaining, new RegExp(String.raw`${literal}(?<=\.[cm]?[jt]s.)`, "g"), "computed");
  }
  return edges;
}

function importGraph(dir: string) {
  const files = new Set(modules(dir));
  return new Map(Array.from(files, (file) => [file, importsOf(dir, file, files)]));
}

function findCycles(dir: string): string[] {
  const graph = importGraph(dir);
  const importers = new Map<string, string[]>();
  for (const [file, edges] of graph) {
    for (const target of edges.keys()) {
      const incoming = importers.get(target) ?? [];
      incoming.push(file);
      importers.set(target, incoming);
    }
  }

  // Kosaraju's first pass orders the modules by finish time on the reversed graph.
  const seen = new Set<string>();
  const order: string[] = [];
  function finish(file: string) {
    if (seen.has(file)) return;
    seen.add(file);
    for (const importer of importers.get(file) ?? []) finish(importer);
    order.push(file);
  }
  for (const file of graph.keys()) finish(file);

  // Each forward walk visits one component. An edge back to its start closes a concrete cycle.
  seen.clear();
  const cycles: string[] = [];
  for (const start of order.reverse()) {
    if (seen.has(start)) continue;
    let cycle: string | undefined;
    function visit(file: string, path: string) {
      seen.add(file);
      const edges = graph.get(file);
      assert.ok(edges);
      for (const target of [...edges.keys()].sort()) {
        const kind = edges.get(target);
        const arrow = kind === "static" ? " -> " : ` -(${kind})-> `;
        const next = path + arrow + target;
        if (target === start) cycle ??= next;
        else if (!seen.has(target)) visit(target, next);
      }
    }
    visit(start, start);
    if (cycle) cycles.push(cycle);
  }
  return cycles.sort();
}

function nonTestModules(dir: string): string[] {
  return modules(dir).filter((file) => !/\.test\.[cm]?[jt]s$/.test(file));
}

function longModules(dir: string, limit: number): string[] {
  const violations: string[] = [];
  for (const file of nonTestModules(dir)) {
    const text = readFileSync(join(dir, file), "utf8");
    const lines = text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    if (lines > limit) violations.push(`${file}: ${lines} lines, over the ${limit}-line limit`);
  }
  return violations;
}

function withFixture(files: Record<string, string>, check: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "recense-structure-"));
  try {
    for (const [file, source] of Object.entries(files)) {
      const path = join(dir, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, source);
    }
    check(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("bin/lib/wt has no import cycle", () => {
  const cycles = findCycles(wtDir);
  assert.deepEqual(cycles, [], cycles.join("\n"));
  const edges = [...importGraph(wtDir).values()].flatMap((imports) => [...imports.values()]);
  assert.ok(edges.length > 0, "expected imports between bin/lib/wt modules");
  assert.ok(edges.includes("static"), "expected a static import between bin/lib/wt modules");
});

test("no non-test module in bin/lib/wt is longer than 1,000 lines", () => {
  assert.ok(nonTestModules(wtDir).length > 0, "expected to count at least one non-test module");
  assert.deepEqual(longModules(wtDir, MAX_MODULE_LINES), []);
});

test("the cycle check names every module in a cycle", () => {
  withFixture(
    {
      "a.ts": 'import {\n  b,\n  type B,\n} from "./b.ts";',
      "b.ts": 'export { c } from "./c.ts";',
      "c.ts": 'const m = await import("./a.ts");\nexport type { B } from "./b.ts";',
      "d.ts": 'await import(pathToFileURL(join(import.meta.dirname, "e.ts")).href);',
      "e.ts": 'import type { D } from "./d.ts";',
      "s.ts": 'import "./s.ts";',
      "sub/x.ts": 'import "../y.ts";',
      "y.ts": 'import "./sub/x.ts";',
    },
    (dir) => {
      assert.deepEqual(findCycles(dir), [
        "a.ts -> b.ts -> c.ts -(dynamic)-> a.ts",
        "d.ts -(computed)-> e.ts -> d.ts",
        "s.ts -> s.ts",
        "sub/x.ts -> y.ts -> sub/x.ts",
      ]);
    },
  );
});

test("the cycle check follows imports with comments, quoted names and attributes", () => {
  for (const [source, cycle] of [
    ['import {\n  b, // note\n} from "./b.ts";', "a.ts -> b.ts -> a.ts"],
    ['import { b /* a\nnote */ } from "./b.ts";', "a.ts -> b.ts -> a.ts"],
    ['export { "a-b" as ab } from "./b.ts";', "a.ts -> b.ts -> a.ts"],
    ["import { 'a-b' as ab } from './b.ts';", "a.ts -> b.ts -> a.ts"],
    ['export * as "a-b" from "./b.ts";', "a.ts -> b.ts -> a.ts"],
    ['const label = "a.ts"; await import(`./b.ts`);', "a.ts -(dynamic)-> b.ts -> a.ts"],
    ['await import("./b.ts", { with: { type: "json" } });', "a.ts -(dynamic)-> b.ts -> a.ts"],
    [`const name = \`b.ts\`; await import(\`./\${name}\`);`, "a.ts -(computed)-> b.ts -> a.ts"],
  ] as const) {
    withFixture({ "a.ts": source, "b.ts": 'import "./a.ts";' }, (dir) => {
      assert.deepEqual(findCycles(dir), [cycle], source);
    });
  }
  withFixture({ "a.ts": `const name = "b"; await import(\`./\${name}.ts\`);`, "b.ts": 'import "./a.ts";' }, (dir) => {
    assert.deepEqual(importsOf(dir, "a.ts"), new Map());
  });
});

test("the cycle check ignores import text that is not an import", () => {
  withFixture(
    {
      "a.ts": 'import "./noise.ts";',
      "fs.ts": 'export type { T } from "./noise.ts";',
      "noise.ts": [
        `const s = "import { a } from './a.ts'";`,
        `export const x = "text from './a.ts'";`,
        "// see a.ts",
        'import "node:fs";',
        'import "a.ts";',
      ].join("\n"),
    },
    (dir) => {
      assert.deepEqual(findCycles(dir), []);
      const expected = new Map([["noise.ts", "static"]]);
      assert.deepEqual(importsOf(dir, "a.ts"), expected);
      assert.deepEqual(importsOf(dir, "fs.ts"), expected);
    },
  );
});

test("the length check names a module past the limit", () => {
  withFixture(
    {
      "exact.ts": "// line\n".repeat(1_000),
      "over.ts": "// line\n".repeat(1_001).trimEnd(),
      "x.test.ts": "// line\n".repeat(1_200),
    },
    (dir) => {
      assert.deepEqual(longModules(dir, MAX_MODULE_LINES), ["over.ts: 1001 lines, over the 1000-line limit"]);
    },
  );
});
