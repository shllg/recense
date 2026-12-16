import { mkdir, symlink, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LIMITS, PublishManifest, RESOURCES_FEATURE } from "@recense/contract";
import { expect, test } from "vitest";
import { executeWork } from "../../server/publish/work.ts";
import { classicPdf } from "../../test/pdf.ts";
import { directFixture } from "../direct-test-support.ts";
import { publishForDestination } from "./destination.ts";
import { publishContext, resolvePublish } from "./resolve.ts";
import { shortcutManifest } from "./shortcut.ts";

async function setup() {
  const f = await directFixture();
  const context = await publishContext(f.source, f.stateDir);
  const warnings: string[] = [];
  const manifest = PublishManifest.parse({
    version: 1,
    title: "Synthetic",
    topics: [],
    files: [],
    writeup: { overview: "", tldr: "", decisions: null, topics: {} },
  });
  const publish = (input = manifest, options = {}) =>
    resolvePublish(
      input,
      { key: "synthetic", ...options },
      f.stateDir,
      f.configDir,
      "instance",
      f.source,
      (s) => warnings.push(s),
      context,
      [f.source],
      executeWork,
    );
  const shortcut = (paths: string[]) =>
    shortcutManifest({ paths }, f.stateDir, f.configDir, f.source, context, [f.source]);
  return { ...f, manifest, publish, shortcut, warnings };
}

test("collects declared PDFs and doc aliases, and negotiates shared blobs with older servers", async () => {
  const f = await setup();
  const pdf = classicPdf();
  await writeFile(join(f.source, "draft.pdf"), pdf);
  await writeFile(join(f.source, "other.pdf"), classicPdf({ count: 8 }));
  const result = await f.publish({
    ...f.manifest,
    resources: [{ path: "spec.PDF", source: "draft.pdf" }],
    writeup: { ...f.manifest.writeup, overview: "[Spec](spec.PDF)" },
    files: [{ path: "other.pdf", role: "doc" }],
  });
  expect(result.request.files.map((f) => [f.role, f.path, f.parent])).toEqual([
    ["asset", "spec.PDF", undefined],
    ["asset", "other.pdf", undefined],
  ]);
  const warnings: string[] = [];
  const current = publishForDestination(result.request, result.blobs, [RESOURCES_FEATURE]);
  expect(current.blobs.size).toBe(2);
  const first = result.request.files[0];
  if (!first) throw new Error("Missing resource");
  const shared = { ...first, path: "picture.png" };
  const old = publishForDestination(
    { ...result.request, files: [...result.request.files, shared] },
    result.blobs,
    [],
    (line) => warnings.push(line),
  );
  expect(warnings).toEqual(["2 PDFs left out: the recense server needs an update\n"]);
  expect(old.request.files).toEqual([shared]);
  expect([...old.blobs.keys()]).toEqual([shared.newBlob]);
});
test("collects parsed relative links from the writeup, Markdown and HTML", async () => {
  const f = await setup();
  await mkdir(join(f.source, "docs"));
  for (const name of ["md spec.pdf", "html.pdf", "linked.pdf", "writeup.pdf", "image.pdf", "code.pdf"])
    await writeFile(join(f.source, name), classicPdf());
  await writeFile(
    join(f.source, "docs/plan.md"),
    "[spec][ref]\n\n[ref]: ../md%20spec.pdf#one\n\n![skip](../image.pdf)\n\n`[skip](../code.pdf)`",
  );
  await writeFile(join(f.source, "docs/plan.html"), '<a href="../html.pdf">spec</a><link href="../linked.pdf">');
  const result = await f.publish({
    ...f.manifest,
    files: [
      { path: "docs/plan.md", role: "doc" },
      { path: "docs/plan.html", role: "doc" },
    ],
    writeup: { ...f.manifest.writeup, overview: "[spec](writeup.pdf) [again](writeup.pdf#x)" },
  });
  expect(
    result.request.files
      .filter((f) => f.role === "asset")
      .map((f) => f.path)
      .sort(),
  ).toEqual(["html.pdf", "linked.pdf", "md spec.pdf", "writeup.pdf"]);
  expect(result.request.files.filter((f) => f.role === "doc").every((d) => !d.assets?.length)).toBe(true);
});
test("skips missing links and links leaving the allowed root", async () => {
  const f = await setup();
  await writeFile(join(f.dir, "outside.pdf"), classicPdf());
  await symlink(join(f.dir, "outside.pdf"), join(f.source, "alias.pdf"));
  await mkdir(join(f.source, "node_modules"));
  await writeFile(join(f.source, "node_modules/dep.pdf"), classicPdf());
  const result = await f.publish({
    ...f.manifest,
    writeup: { ...f.manifest.writeup, overview: "[1](missing.pdf) [2](alias.pdf) [3](node_modules/dep.pdf)" },
  });
  expect(result.request.files).toEqual([]);
  expect(f.warnings).toHaveLength(3);
});
test("a folder includes PDFs, skips oversized files, and a named PDF stays refused", async () => {
  const f = await setup();
  await mkdir(join(f.source, "folder"));
  await writeFile(join(f.source, "folder/spec.pdf"), classicPdf());
  await writeFile(join(f.source, "folder/large.pdf"), "");
  await truncate(join(f.source, "folder/large.pdf"), LIMITS.assetBytes + 1);
  const { manifest, ...options } = await f.shortcut(["folder"]);
  expect(options.skipped).toContainEqual(
    expect.objectContaining({ path: "large.pdf", reason: "over the 25 MiB limit" }),
  );
  expect((await f.publish(manifest, options)).request.files.map((f) => [f.role, f.path])).toEqual([
    ["asset", "spec.pdf"],
  ]);
  await expect(f.shortcut(["folder/spec.pdf"])).rejects.toThrow("named PDF");
  await expect(f.publish({ ...f.manifest, resources: [{ path: "folder/large.pdf" }] })).rejects.toThrow(
    /resources\.0: folder\/large\.pdf.*25 MiB/,
  );
  await expect(
    f.publish({ ...f.manifest, writeup: { ...f.manifest.writeup, overview: "[PDF](folder/large.pdf)" } }),
  ).rejects.toThrow(/large\.pdf.*25 MiB/);
});
