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
  const publishShortcut = ({ manifest, ...options }: Awaited<ReturnType<typeof shortcut>>) =>
    publish(manifest, options);
  return { ...f, manifest, publish, shortcut, publishShortcut, warnings };
}

test("collects declared PDFs and doc aliases, and negotiates shared blobs with older servers", async () => {
  const f = await setup();
  const pdf = classicPdf();
  await writeFile(join(f.source, "draft.pdf"), pdf);
  await writeFile(join(f.source, "other.pdf"), classicPdf({ count: 8 }));
  const result = await f.publish({
    ...f.manifest,
    resources: [{ path: "spec.PDF", source: "draft.pdf" }],
    writeup: { ...f.manifest.writeup, overview: "[Spec](spec.PDF) [Other](other.pdf)" },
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
  const shared = { ...first, path: "plan.md", role: "doc" as const };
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
  for (const name of [
    "docs/md spec.pdf",
    "docs/html.pdf",
    "docs/linked.pdf",
    "writeup.pdf",
    "docs/image.pdf",
    "docs/code.pdf",
    "outside.pdf",
  ])
    await writeFile(join(f.source, name), classicPdf());
  await writeFile(
    join(f.source, "docs/plan.md"),
    "[spec][ref]\n\n[ref]: md%20spec.pdf?v=2#one\n\n![preview](image.pdf)\n\n`[skip](code.pdf)` [outside](../outside.pdf) [alias](alias.pdf) [shared](shared.pdf)",
  );
  for (const name of ["alias.pdf", "shared.pdf"])
    await symlink(join(f.source, "outside.pdf"), join(f.source, "docs", name));
  await writeFile(
    join(f.source, "docs/plan.html"),
    '<a href="html.pdf?v=2">spec</a><link href="html.pdf?v=2"><link href="linked.pdf#part?x"><a href="../outside.pdf">outside</a>',
  );
  const result = await f.publish({
    ...f.manifest,
    files: [
      { path: "docs/plan.md", role: "doc" },
      { path: "docs/plan.html", role: "doc" },
    ],
    writeup: {
      ...f.manifest.writeup,
      overview: "[spec](writeup.pdf?v=2) [again](writeup.pdf#x) [shared](docs/shared.pdf)",
    },
  });
  expect(
    result.request.files
      .filter((f) => f.role === "asset")
      .map((f) => f.path)
      .sort(),
  ).toEqual(["docs/image.pdf", "docs/linked.pdf", "docs/md spec.pdf", "docs/shared.pdf", "writeup.pdf"]);
  expect(f.warnings.join("")).not.toContain("image.pdf");
  expect(f.warnings.filter((line) => line.includes("html.pdf"))).toEqual([
    "recense: skipped html.pdf?v=2: an HTML link to a PDF cannot carry a query\n",
  ]);
  expect(f.warnings.filter((line) => line.includes("outside.pdf"))).toEqual([
    "recense: skipped ../outside.pdf: target leaves the linking folder\n",
  ]);
  for (const name of ["alias.pdf", "shared.pdf"])
    expect(f.warnings.some((line) => line.includes(name) && line.includes("leaves the linking folder"))).toBe(true);
  expect(result.request.files.filter((f) => f.role === "doc").every((d) => !d.assets?.length)).toBe(true);

  await writeFile(join(f.source, "docs/plan.md"), "[spec](html.pdf?v=2)");
  const markdown = await f.publish({ ...f.manifest, files: [{ path: "docs/plan.md", role: "doc" }] });
  expect(markdown.request.files.filter((file) => file.role === "asset").map((file) => file.path)).toEqual([
    "docs/html.pdf",
  ]);
});
test("Markdown doc images use the PDF link guards in both publish paths, never in the writeup", async () => {
  const f = await setup();
  await mkdir(join(f.source, "docs"));
  for (const name of ["docs/one.pdf", "docs/two.PDF", "outside.pdf", "writeup.pdf", "docs/credentials.pdf"])
    await writeFile(join(f.source, name), classicPdf());
  await writeFile(join(f.source, "docs/bad.pdf"), "not a PDF");
  await symlink(join(f.source, "outside.pdf"), join(f.source, "docs/alias.pdf"));
  await writeFile(
    join(f.source, "docs/preview.md"),
    '![one](one.pdf?x#part) <img src="two%2ePDF"> ![again](one.pdf)\n\n' +
      "![](../outside.pdf) ![](alias.pdf) ![](credentials.pdf) ![](bad.pdf)",
  );
  const { manifest, ...options } = await f.shortcut(["docs/preview.md"]);
  for (const publishOptions of [{}, options]) {
    const { request } = await f.publish(
      {
        ...manifest,
        writeup: { ...f.manifest.writeup, overview: "![unchanged](writeup.pdf)" },
      },
      publishOptions,
    );
    expect(request.files.map(({ path, role, parent }) => [path, role, parent])).toEqual([
      ["preview.md", "doc", undefined],
      ["one.pdf", "asset", undefined],
      ["two.PDF", "asset", undefined],
    ]);
    expect(request.files[0]?.assets ?? []).toEqual([]);
    const warnings = f.warnings.splice(0).join("");
    expect(warnings).not.toMatch(/one\.pdf|two%2ePDF|not a supported image/);
    expect(warnings).toContain("outside.pdf: not a local visible PDF");
    expect(warnings).toContain("alias.pdf: target leaves the linking folder");
    expect(warnings).toContain("credentials.pdf: not a local visible PDF");
    expect(warnings).toContain("bad.pdf: invalid PDF signature");
  }
});
test("HTML embeds use the guarded PDF collector in both publish paths", async () => {
  const f = await setup();
  await mkdir(join(f.source, "docs"));
  const names = ["one.pdf", "two.PDF", "three.pdf", "shadow.pdf"];
  for (const name of [...names, "hidden.pdf", "query.pdf", "credentials.pdf", "other.png"])
    await writeFile(join(f.source, "docs", name), classicPdf());
  await writeFile(join(f.source, "outside.pdf"), classicPdf());
  await symlink(join(f.source, "outside.pdf"), join(f.source, "docs/alias.pdf"));
  await writeFile(join(f.source, "docs/bad.pdf"), "not a PDF");
  await writeFile(
    join(f.source, "docs/plan.html"),
    `
    <embed src="one.pdf#page=8"><object data="two%2ePDF">fallback</object><iframe src="three.pdf"></iframe>
    <div><template shadowrootmode="open"><embed src="shadow.pdf"><object data="one.pdf"></object>
      <iframe src="two.PDF"></iframe></template></div>
    <div><template shadowrootmode="closed"><object data="hidden.pdf"></object></template></div>
    <template><embed src="hidden.pdf"></template><iframe src="hidden.pdf" srcdoc=""></iframe>
    <iframe srcdoc="&lt;embed src='hidden.pdf'>"></iframe><iframe src="query.pdf?v"></iframe>
    <embed src="data:application/pdf;base64,QQ=="><object data="javascript:bad()"></object>
    <embed src="other.png"><object data="../outside.pdf"></object><iframe src="alias.pdf"></iframe>
    <embed src="credentials.pdf"><object data="bad.pdf"></object>`,
  );
  const { manifest, ...options } = await f.shortcut(["docs/plan.html"]);
  for (const publishOptions of [{}, options]) {
    const { request } = await f.publish(manifest, publishOptions);
    expect(request.files.map(({ path, role, parent }) => [path, role, parent])).toEqual([
      ["plan.html", "doc", undefined],
      ...names.map((name) => [name, "asset", undefined]),
    ]);
    expect(request.files[0]?.assets ?? []).toEqual([]);
    const warnings = f.warnings.splice(0).join("");
    expect(warnings).not.toMatch(/hidden|javascript|base64|other.png/);
    expect(warnings).toContain("query.pdf?v: an HTML link to a PDF cannot carry a query");
    expect(warnings).toContain("outside.pdf: not a local visible PDF");
    expect(warnings).toContain("alias.pdf: target leaves the linking folder");
    expect(warnings).toContain("credentials.pdf: not a local visible PDF");
    expect(warnings).toContain("bad.pdf: invalid PDF signature");
  }
});

test("HTML area and SVG links carry their PDFs", async () => {
  const f = await setup();
  for (const name of ["map.pdf", "svg.pdf", "drawing.pdf"]) await writeFile(join(f.source, name), classicPdf());
  await writeFile(
    join(f.source, "plan.html"),
    '<map><area href="map.pdf#detail"></map><svg><a href="svg.pdf"/><a xlink:href="drawing.pdf"/></svg>',
  );
  const result = await f.publish({ ...f.manifest, files: [{ path: "plan.html", role: "doc" }] });
  expect(
    result.request.files
      .filter((file) => file.role === "asset")
      .map((file) => file.path)
      .sort(),
  ).toEqual(["drawing.pdf", "map.pdf", "svg.pdf"]);
  expect(f.warnings).toEqual([]);
});

test("a base URL skips anchor PDFs and warns once per distinct PDF href on each publish", async () => {
  const f = await setup();
  await mkdir(join(f.source, "specs"));
  for (const name of ["guide.pdf", "specs/guide.pdf"]) await writeFile(join(f.source, name), classicPdf());
  await writeFile(
    join(f.source, "plan.html"),
    '<a href="guide.pdf"></a><area href="guide.pdf"><a href="page.html#guide.pdf"></a><base href="specs/">' +
      '<svg><a xlink:href="guide.pdf?draft#p1"/><a href="guide.pdf#p2"/></svg>' +
      '<embed src="guide.pdf"><object data="object.pdf"></object><iframe src="frame.pdf"></iframe>',
  );
  const { manifest, ...options } = await f.shortcut(["plan.html"]);
  for (const publishOptions of [{}, options]) {
    const result = await f.publish(manifest, publishOptions);
    expect(result.request.files.map((file) => file.role)).toEqual(["doc"]);
    expect(f.warnings.splice(0)).toEqual([
      "recense: skipped guide.pdf: the HTML doc sets a base URL\n",
      "recense: skipped guide.pdf?draft#p1: the HTML doc sets a base URL\n",
      "recense: skipped guide.pdf#p2: the HTML doc sets a base URL\n",
      "recense: skipped object.pdf: the HTML doc sets a base URL\n",
      "recense: skipped frame.pdf: the HTML doc sets a base URL\n",
    ]);
  }
});

test("a base URL skips only relative PDF links, including encoded extensions and asset tags", async () => {
  const f = await setup();
  for (const name of ["guide.pdf", "linked.pdf"]) await writeFile(join(f.source, name), classicPdf());
  await writeFile(
    join(f.source, "plan.html"),
    `<base href="specs/"><a href="https://x.test/a.pdf"></a><a href="/a.pdf"></a>
     <a href="guide%2epdf"></a><a href="invalid%zz%2epdf"></a><link href="linked.pdf">`,
  );
  const { manifest, ...options } = await f.shortcut(["plan.html"]);
  for (const publishOptions of [{}, options]) {
    const result = await f.publish(manifest, publishOptions);
    expect(result.request.files.map((file) => file.path)).toEqual(["plan.html"]);
    expect(f.warnings.splice(0)).toEqual([
      "recense: skipped guide%2epdf: the HTML doc sets a base URL\n",
      "recense: skipped linked.pdf: the HTML doc sets a base URL\n",
    ]);
  }
});

test("ten repeated invalid PDF links and folder escapes produce one warning each", async () => {
  const f = await setup();
  await mkdir(join(f.source, "docs"));
  await writeFile(
    join(f.source, "docs/plan.html"),
    '<a href="bad%zz.pdf"></a><a href="../outside.pdf"></a>'.repeat(10),
  );
  const result = await f.publish({ ...f.manifest, files: [{ path: "docs/plan.html", role: "doc" }] });
  expect(result.request.files.map((file) => file.role)).toEqual(["doc"]);
  expect(f.warnings).toEqual([
    "recense: skipped bad%zz.pdf: not a local visible PDF\n",
    "recense: skipped ../outside.pdf: target leaves the linking folder\n",
  ]);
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
test("a named PDF and a folder of only PDFs publish parentless assets", async () => {
  const f = await setup();
  await mkdir(join(f.source, "folder"));
  await writeFile(join(f.source, "folder/spec.pdf"), classicPdf());
  const named = await f.shortcut(["./folder/spec.pdf"]);
  expect(named.docArguments.get("spec.pdf")).toBe("./folder/spec.pdf");
  expect(named.manifest.resources).toEqual([{ path: "spec.pdf", source: join(f.source, "folder/spec.pdf") }]);
  const { request } = await f.publishShortcut(named);
  expect(request.files.map((file) => [file.role, file.path, file.parent])).toEqual([["asset", "spec.pdf", undefined]]);
  await writeFile(join(f.source, "folder/appendix.PDF"), classicPdf({ title: "(Appendix)" }));
  const folder = await f.shortcut(["folder"]);
  const result = await f.publishShortcut(folder);
  expect(result.request.files.map((file) => [file.role, file.path])).toEqual([
    ["asset", "appendix.PDF"],
    ["asset", "spec.pdf"],
  ]);
  expect(result.request.title).toBe("Appendix");
});

test("a named PDF is refused when its real file has no PDF suffix", async () => {
  const f = await setup();
  await writeFile(join(f.source, "paper"), classicPdf());
  await symlink("paper", join(f.source, "alias.pdf"));
  await expect(f.shortcut(["./alias.pdf"])).rejects.toMatchObject({
    message: "a named PDF must be a .pdf file: ./alias.pdf",
  });
  await expect(f.publish({ ...f.manifest, resources: [{ path: "alias.pdf" }] })).rejects.toThrow(
    "resources.0: alias.pdf: resource source must end in .pdf",
  );
});

test("a symlink without a PDF suffix publishes the PDF under its real file name", async () => {
  const f = await setup();
  await writeFile(join(f.source, "paper.pdf"), classicPdf());
  await symlink("paper.pdf", join(f.source, "alias"));
  const shortcut = await f.shortcut(["./alias"]);
  expect(shortcut.docArguments.get("paper.pdf")).toBe("./alias");
  const { request } = await f.publishShortcut(shortcut);
  expect(request.files).toMatchObject([{ role: "asset", path: "paper.pdf" }]);
});

test("a PDF with a private-key marker publishes only outside folder arguments", async () => {
  const f = await setup();
  const kind = "OPENSSH PRIVATE KEY";
  const marker = Buffer.from(`-----BEGIN ${kind}-----\n${"A".repeat(64)}\n-----END ${kind}-----\n`);
  await mkdir(join(f.source, "folder"));
  await writeFile(join(f.source, "folder/spec.pdf"), Buffer.concat([classicPdf(), marker]));
  await writeFile(join(f.source, "folder/plan.md"), "# Plan");

  const named = await f.publishShortcut(await f.shortcut(["./folder/spec.pdf"]));
  expect(named.request.files).toMatchObject([{ role: "asset", path: "spec.pdf" }]);

  const both = await f.shortcut(["./folder/spec.pdf", "folder"]);
  await expect(f.publishShortcut(both)).rejects.toMatchObject({
    message: "./folder/spec.pdf: may hold a secret",
  });

  const walked = await f.publishShortcut(await f.shortcut(["folder"]));
  expect(walked.request.files).toMatchObject([{ role: "doc", path: "plan.md" }]);
  expect(f.warnings).toEqual(["recense: skipped spec.pdf: may hold a secret\n"]);
});

test("a folder skips oversized PDFs while a named PDF reports the argument and limit", async () => {
  const f = await setup();
  await mkdir(join(f.source, "folder"));
  await writeFile(join(f.source, "folder/spec.pdf"), classicPdf());
  await writeFile(join(f.source, "folder/large.pdf"), classicPdf());
  await truncate(join(f.source, "folder/large.pdf"), LIMITS.assetBytes + 1);
  await writeFile(join(f.source, "folder/plan.md"), "# Plan");
  const { manifest, ...options } = await f.shortcut(["folder"]);
  expect(options.skipped).toContainEqual(
    expect.objectContaining({ path: "large.pdf", reason: "over the 25 MiB limit" }),
  );
  expect((await f.publish(manifest, options)).request.files.map((f) => [f.role, f.path])).toEqual([
    ["doc", "plan.md"],
    ["asset", "spec.pdf"],
  ]);
  const named = await f.shortcut(["./folder/large.pdf"]);
  await expect(f.publishShortcut(named)).rejects.toMatchObject({
    message: "./folder/large.pdf is 25.0 MiB; a PDF may be at most 25 MiB",
  });
  await expect(f.publish({ ...f.manifest, resources: [{ path: "folder/large.pdf" }] })).rejects.toThrow(
    /^resources\.0: folder\/large\.pdf is 25\.0 MiB; a PDF may be at most 25 MiB$/,
  );
  await expect(
    f.publish({ ...f.manifest, writeup: { ...f.manifest.writeup, overview: "[PDF](folder/large.pdf)" } }),
  ).rejects.toThrow(/large\.pdf.*25 MiB/);
});

test("an invalid PDF names its escaped argument, while a manifest keeps the resource label", async () => {
  const f = await setup();
  await mkdir(join(f.source, "folder"));
  await writeFile(join(f.source, "folder/bad.pdf"), "Not a PDF");
  await symlink("folder/bad.pdf", join(f.source, "alias\u202e.pdf"));
  const named = await f.shortcut(["folder", "./alias\u202e.pdf"]);
  await expect(f.publishShortcut(named)).rejects.toMatchObject({
    message: "./alias\\u{202e}.pdf: invalid PDF signature",
  });
  await expect(f.publish({ ...f.manifest, resources: [{ path: "folder/bad.pdf" }] })).rejects.toMatchObject({
    message: "resources.0: folder/bad.pdf: invalid PDF signature",
  });
});

test("a named PDF still reports its argument if it changes before upload", async () => {
  const f = await setup();
  const file = join(f.source, "paper.pdf");
  await writeFile(file, classicPdf());
  const { blobs } = await f.publishShortcut(await f.shortcut(["./paper.pdf"]));
  await writeFile(file, "Invalid replacement");
  const [blob] = blobs.values();
  await expect(blob?.read()).rejects.toMatchObject({ message: "./paper.pdf: invalid PDF signature" });
});

test.each(["spec-v2.pdf", "other.pdf"])(
  "resolves a declared resource and a link through a symlink to %s",
  async (target) => {
    const f = await setup();
    const folder = join(f.source, "docs");
    await mkdir(folder);
    for (const name of ["spec-v2.pdf", "other.pdf"]) await writeFile(join(folder, name), classicPdf());
    await symlink(target, join(folder, "spec.pdf"));
    await writeFile(join(folder, "plan.md"), "[Spec](spec.pdf)");
    const result = f.publish({
      ...f.manifest,
      resources: [{ path: "docs/spec.pdf", source: "docs/spec-v2.pdf" }],
      files: [{ path: "docs/plan.md", role: "doc" }],
    });
    if (target === "spec-v2.pdf") {
      const { request } = await result;
      expect(request.files.filter((file) => file.role === "asset").map((file) => file.path)).toEqual(["docs/spec.pdf"]);
      expect(f.warnings).toEqual([]);
    } else {
      await expect(result).rejects.toThrow(
        `conflicting PDF sources for docs/spec.pdf: ${join(folder, "spec-v2.pdf")} and ${join(folder, "spec.pdf")}`,
      );
    }
  },
);

test("two docs mapping different PDF sources to one review path refuse the publish", async () => {
  const f = await setup();
  for (const dir of ["first", "second"]) {
    await mkdir(join(f.source, dir));
    await writeFile(join(f.source, dir, "plan.md"), "[Spec](spec.pdf)");
    await writeFile(join(f.source, dir, "spec.pdf"), classicPdf());
  }
  await expect(
    f.publish({
      ...f.manifest,
      files: [
        { path: "docs/a.md", role: "doc", source: "first/plan.md" },
        { path: "docs/b.md", role: "doc", source: "second/plan.md" },
      ],
    }),
  ).rejects.toThrow(/docs\/spec.pdf: .*first\/spec.pdf and .*second\/spec.pdf/);
});

test("only glossary definitions contribute PDF links", async () => {
  const f = await setup();
  for (const name of ["term.pdf", "alias.pdf", "definition.pdf"]) await writeFile(join(f.source, name), classicPdf());
  const result = await f.publish({
    ...f.manifest,
    writeup: {
      ...f.manifest.writeup,
      glossary: [
        { term: "[Term](term.pdf)", aliases: ["[Alias](alias.pdf)"], definition: "[Definition](definition.pdf)" },
      ],
    },
  });
  expect(result.request.files.map((file) => file.path)).toEqual(["definition.pdf"]);
});
