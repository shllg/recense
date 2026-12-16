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

type Token =
  | { kind: "name" | "string" | "punct"; value: string }
  | { kind: "template"; value: string | null }
  | { kind: "regex"; value: null };

function punct(token: Token | undefined, ...values: string[]): boolean {
  return token?.kind === "punct" && values.includes(token.value);
}

function literalValue(token: Token | undefined): string | null {
  return token?.kind === "string" || token?.kind === "template" ? token.value : null;
}

function startsRegex(previous: Token | undefined): boolean {
  if (!previous) return true;
  if (previous.kind === "punct") return !punct(previous, ")", "]", "}");
  return (
    previous.kind === "name" &&
    /^(return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/.test(previous.value)
  );
}

function tokens(source: string): Token[] {
  const result: Token[] = [];
  const trivia = /\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?(?:\*\/|$)/y;
  const word = /[\p{L}\p{N}_$]+/uy;
  let offset = 0;

  function readString(quote: string) {
    const start = ++offset;
    while (offset < source.length && source[offset] !== quote) {
      offset += source[offset] === "\\" ? 2 : 1;
    }
    result.push({ kind: "string", value: source.slice(start, offset) });
    offset++;
  }

  function readRegex() {
    offset++;
    let inClass = false;
    while (offset < source.length) {
      const char = source[offset++];
      if (char === "\\") offset++;
      else if (char === "[") inClass = true;
      else if (char === "]") inClass = false;
      else if (char === "/" && !inClass) break;
    }
    while (/[a-z]/i.test(source.charAt(offset))) offset++;
    result.push({ kind: "regex", value: null });
  }

  function readTemplate() {
    const start = ++offset;
    const template: Token = { kind: "template", value: null };
    result.push(template);
    let interpolated = false;
    while (offset < source.length) {
      const char = source[offset++];
      if (char === "\\") offset++;
      else if (char === "`") {
        if (!interpolated) template.value = source.slice(start, offset - 1);
        return;
      } else if (char === "$" && source[offset] === "{") {
        interpolated = true;
        offset++;
        result.push({ kind: "punct", value: "{" });
        readCode(true);
      }
    }
  }

  function readCode(substitution: boolean) {
    let braceDepth = 0;
    while (offset < source.length) {
      trivia.lastIndex = offset;
      if (trivia.test(source)) {
        offset = trivia.lastIndex;
        continue;
      }
      const char = String.fromCodePoint(source.codePointAt(offset) ?? 0);
      word.lastIndex = offset;
      const name = word.exec(source);
      if (name) {
        result.push({ kind: "name", value: name[0] });
        offset = word.lastIndex;
      } else if (char === '"' || char === "'") {
        readString(char);
      } else if (char === "`") {
        readTemplate();
      } else if (char === "/" && startsRegex(result.at(-1))) {
        readRegex();
      } else {
        offset += char.length;
        result.push({ kind: "punct", value: char });
        if (char === "{") braceDepth++;
        if (char === "}") {
          if (substitution && braceDepth === 0) return;
          braceDepth--;
        }
      }
    }
  }

  readCode(false);
  return result;
}

function importsOf(dir: string, file: string, known = new Set(modules(dir))): Map<string, EdgeKind> {
  const parts = tokens(readFileSync(join(dir, file), "utf8"));
  const edges = new Map<string, EdgeKind>();
  function collect(specifier: string, kind: EdgeKind) {
    if (posix.isAbsolute(specifier) || specifier.includes(":")) return;
    if (kind !== "computed" && !specifier.startsWith("./") && !specifier.startsWith("../")) return;
    const target = posix.join(posix.dirname(file), specifier);
    if (known.has(target) && !edges.has(target)) edges.set(target, kind);
  }

  const dynamic: string[] = [];
  let computed = false;
  for (const [i, token] of parts.entries()) {
    if (token.kind !== "name" || (token.value !== "import" && token.value !== "export")) continue;
    if (punct(parts[i - 1], ".")) continue;
    const next = parts[i + 1];
    if (token.value === "import") {
      if (punct(next, ".")) continue;
      if (punct(next, "(")) {
        const specifier = literalValue(parts[i + 2]);
        if (specifier !== null && punct(parts[i + 3], ",", ")")) {
          dynamic.push(specifier);
        } else {
          computed = true;
        }
        continue;
      }
      if (next?.kind === "string") {
        collect(next.value, "static");
        continue;
      }
    }
    for (let j = i + 1; j < parts.length; j++) {
      const part = parts[j];
      if (part?.kind === "name" && part.value === "from") {
        const specifier = parts[j + 1];
        if (specifier?.kind === "string") {
          collect(specifier.value, "static");
          break;
        }
      }
      if (part?.kind !== "name" && part?.kind !== "string" && !punct(part, "{", "}", ",", "*")) break;
    }
  }
  for (const specifier of dynamic) collect(specifier, "dynamic");
  if (computed) {
    for (const token of parts) {
      const value = literalValue(token);
      if (value !== null && /\.[cm]?[jt]s$/.test(value)) collect(value, "computed");
    }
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
    ['import { b } from /* c */ "./b.ts";', "a.ts -> b.ts -> a.ts"],
    ['export { b } from /* c */ "./b.ts";', "a.ts -> b.ts -> a.ts"],
    ['import { b } from // x\n"./b.ts";', "a.ts -> b.ts -> a.ts"],
    ['import /* c */ "./b.ts";', "a.ts -> b.ts -> a.ts"],
    ['import from from "./b.ts";', "a.ts -> b.ts -> a.ts"],
    ['export { "a-b" as ab } from "./b.ts";', "a.ts -> b.ts -> a.ts"],
    ["import { 'a-b' as ab } from './b.ts';", "a.ts -> b.ts -> a.ts"],
    ['export * as "a-b" from "./b.ts";', "a.ts -> b.ts -> a.ts"],
    ['const label = "a.ts"; await import(`./b.ts`);', "a.ts -(dynamic)-> b.ts -> a.ts"],
    ['await import("./b.ts", { with: { type: "json" } });', "a.ts -(dynamic)-> b.ts -> a.ts"],
    ['const re = /["\'`/]+/g; await import("./b.ts");', "a.ts -(dynamic)-> b.ts -> a.ts"],
    [`const s = \`\${{ value: \`\${"}"}\${await import("./b.ts")}\` }.value}\`;`, "a.ts -(dynamic)-> b.ts -> a.ts"],
    [
      `console.log("can't", await import(new URL("./b.ts", import.meta.url)), "a.ts'");`,
      "a.ts -(computed)-> b.ts -> a.ts",
    ],
    [`const name = \`b.ts\`; await import(\`./\${name}\`);`, "a.ts -(computed)-> b.ts -> a.ts"],
  ] as const) {
    withFixture({ "a.ts": source, "b.ts": 'import "./a.ts";' }, (dir) => {
      assert.deepEqual(findCycles(dir), [cycle], source);
    });
  }
  // A runtime path whose module name appears in no string literal is a known gap of the scan.
  withFixture({ "a.ts": `const name = "b"; await import(\`./\${name}.ts\`);`, "b.ts": "" }, (dir) => {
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
        '// await import("./a.ts");',
        '/* import "./a.ts"; */',
        String.raw`const call = "import(\"./a.ts\")";`,
        'const example = `\nimport "./a.ts";\n`;',
        'x.import("./a.ts");',
        'const q = a / b / c;\n// import "./a.ts";',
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
