// @vitest-environment node
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseSync } from "vite";
import { expect, test } from "vitest";

test("lazy pane retries increment the latest attempt with a state updater", async () => {
  const pane = await readFile(new URL("./components/ui/LazyPane.tsx", import.meta.url), "utf8");
  expect(pane).toMatch(/setAttempt\(\((\w+)\)\s*=>[\s\S]*?number:\s*\1\.number\s*\+\s*1/);
});

test("only diff adapter modules and the parse worker import the diff library; route is lazy", async () => {
  const root = fileURLToPath(new URL("./", import.meta.url));
  const files = (await readdir(root, { recursive: true })).filter(
    (path) => /\.tsx?$/.test(path) && !path.includes(".test."),
  );
  const importers: string[] = [];
  for (const path of files)
    if ((await readFile(`${root}${path}`, "utf8")).includes("@pierre/diffs")) importers.push(path);
  expect(importers.sort()).toEqual([
    "components/diff/FileDiff.tsx",
    "components/diff/GutterComment.tsx",
    "components/diff/parse.worker.ts",
    "components/diff/theme.ts",
  ]);
  const diff = await readFile(`${root}components/diff/LazyDiffPane.tsx`, "utf8");
  expect(diff).toContain('() => import("./DiffPane.tsx")');
  expect(diff).toContain("<LazyPane load={load}");
  expect(await readFile(`${root}components/ui/LazyPane.tsx`, "utf8")).toContain("lazy(load)");

  const { program, errors } = parseSync("LazyDiffPane.tsx", diff);
  expect(errors).toEqual([]);
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration" && statement.source.value === "./DiffPane.tsx")
      expect(statement.importKind).toBe("type");
  }
});
