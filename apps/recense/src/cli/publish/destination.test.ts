import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import {
  AGENT_NOTE_QUOTES_FEATURE,
  Capabilities,
  DIFF_IMAGES_FEATURE,
  FLAGGED_TEXT_SIDE_FEATURE,
  MEDIA_PINS_FEATURE,
  NEWS_TARGETS_FEATURE,
  type PublishFile,
  PublishManifest,
  type PublishRequest,
  QUESTIONS_FEATURE,
  RevisionView,
} from "@recense/contract";
import { expect, test } from "vitest";
import { classicPdf } from "../../test/pdf.ts";
import { VERSION } from "../../version.ts";
import { directFixture } from "../direct-test-support.ts";
import { CliError } from "../http.ts";
import { publishForDestination } from "./destination.ts";

test("older servers refuse a PDF alone and warn when files or a writeup can still publish", () => {
  const bytes = classicPdf();
  const hash = createHash("sha256").update(bytes).digest("hex");
  const pdf: PublishFile = {
    path: "paper.pdf",
    role: "asset",
    flag: null,
    oldPath: null,
    oldBlob: null,
    newBlob: hash,
  };
  const request: PublishRequest = {
    reviewKey: "a".repeat(64),
    repo: null,
    branch: null,
    title: "Synthetic",
    base: null,
    head: null,
    topics: [],
    writeup: { overview: "", tldr: "", decisions: null, topics: {} },
    files: [pdf],
  };
  const blobs = new Map([[hash, { size: bytes.length, read: async () => bytes }]]);
  const warnings: string[] = [];
  const legacy = () => publishForDestination(request, blobs, [QUESTIONS_FEATURE], (line) => warnings.push(line));
  expect(legacy).toThrow(new CliError(`Update the recense server to ${VERSION} to publish a PDF.`));
  expect(warnings).toEqual([]);
  for (const file of [
    { role: "doc", path: "plan.md" },
    { role: "questions", path: "set.json" },
    { role: "diff", path: "code.ts", status: "added" },
  ] as const) {
    const other = { ...pdf, ...file, newBlob: "b".repeat(64) };
    request.files = [pdf, other];
    const result = legacy();
    expect(result.request.files).toEqual([other]);
    expect(result.blobs.has(hash)).toBe(false);
    expect(warnings.splice(0)).toEqual(["1 PDF left out: the recense server needs an update\n"]);
  }
  request.files = [pdf];
  request.writeup.overview = "See the spec.";
  const result = legacy();
  expect(result.request).toEqual({ ...request, files: [] });
  expect(result.blobs.has(hash)).toBe(false);
  expect(warnings).toEqual(["1 PDF left out: the recense server needs an update\n"]);
});

test("publish omits pins with one warning for an older server and keeps the images", () => {
  const hash = "b".repeat(64);
  const files = ["one.png", "two.png"].map((path) => ({
    path,
    role: "asset" as const,
    newBlob: hash,
    oldPath: null,
    oldBlob: null,
    flag: null,
  }));
  const mediaPins = files.map(({ path }) => ({ path, pins: [{ x: 1, y: 1, note: "Save" }] }));
  const request: PublishRequest = {
    reviewKey: "a".repeat(64),
    repo: null,
    branch: null,
    title: "Synthetic",
    base: null,
    head: null,
    topics: [],
    writeup: { overview: "![One](one.png) ![Two](two.png)", tldr: "", decisions: null, topics: {} },
    files,
    mediaPins,
  };
  const blobs = new Map([[hash, { size: 0, read: async () => Buffer.alloc(0) }]]);
  const warnings: string[] = [];
  const publish = (features: string[]) =>
    publishForDestination(request, blobs, features, (line) => warnings.push(line));
  const older = publish([]);
  expect(older.request).not.toHaveProperty("mediaPins");
  expect(older.request.files).toEqual(files);
  expect(older.blobs).toBe(blobs);
  expect(warnings.splice(0)).toEqual(["pins left out: the recense server needs an update\n"]);
  expect(publish([MEDIA_PINS_FEATURE]).request.mediaPins).toEqual(mediaPins);
  expect(warnings).toEqual([]);
});

test("legacy destinations receive text, docs and assets even when images share their hashes", () => {
  const only = "a".repeat(64);
  const asset = "b".repeat(64);
  const old = "c".repeat(64);
  const next = "d".repeat(64);
  const doc = "e".repeat(64);
  const file: PublishFile = {
    path: "art.png",
    role: "diff",
    status: "modified",
    flag: "binary",
    oldPath: null,
    oldBlob: null,
    newBlob: null,
    image: { old: { blob: only }, new: { blob: asset } },
  };
  const request: PublishRequest = {
    reviewKey: "a".repeat(64),
    repo: null,
    branch: null,
    title: "Synthetic",
    base: null,
    head: null,
    topics: [],
    writeup: { overview: "", tldr: "", decisions: null, topics: {} },
    files: [
      file,
      {
        ...file,
        path: "art.svg",
        flag: null,
        oldBlob: old,
        newBlob: next,
        image: { old: { blob: old }, new: { blob: next } },
      },
      { ...file, path: "copy.png", image: { old: { blob: doc }, new: { blob: only } } },
      { path: "plan.md", role: "doc", flag: null, oldPath: null, oldBlob: null, newBlob: doc },
      { path: "photo.png", role: "asset", flag: null, oldPath: null, oldBlob: null, newBlob: asset },
    ],
  };
  const blobs = new Map(
    [only, asset, old, next, doc].map((hash) => [hash, { size: 0, read: async () => Buffer.alloc(0) }]),
  );
  const legacy = publishForDestination(request, blobs, []);
  expect(legacy.request.files).toEqual(request.files.map(({ image: _image, ...rest }) => rest));
  expect([...legacy.blobs.keys()]).toEqual([asset, old, next, doc]);
  const current = publishForDestination(request, blobs, [DIFF_IMAGES_FEATURE]);
  expect(current.request.files[0]?.image).toEqual(file.image);
  expect(current.blobs.has(only)).toBe(true);
});

test("destination support keeps flagged text blobs and fallback keeps only shared blobs", () => {
  const oldText = "a".repeat(64);
  const newText = "b".repeat(64);
  const binary = "c".repeat(64);
  const toBinary: PublishFile = {
    path: "to-binary.dat",
    role: "diff",
    status: "modified",
    oldPath: null,
    flag: "binary",
    oldBlob: oldText,
    oldHash: null,
    newBlob: null,
    newHash: binary,
  };
  const toText = { ...toBinary, path: "to-text.dat", oldBlob: null, oldHash: binary, newBlob: newText, newHash: null };
  const shared: PublishFile = {
    path: "plan.md",
    role: "doc",
    oldPath: null,
    flag: null,
    oldBlob: null,
    newBlob: oldText,
  };
  const request: PublishRequest = {
    reviewKey: "a".repeat(64),
    repo: null,
    branch: null,
    title: "Synthetic",
    base: null,
    head: null,
    topics: [],
    writeup: { overview: "", tldr: "", decisions: null, topics: {} },
    files: [toBinary, toText, shared],
  };
  const blobs = new Map([oldText, newText].map((hash) => [hash, { size: 0, read: async () => Buffer.alloc(0) }]));
  expect(publishForDestination(request, blobs, [FLAGGED_TEXT_SIDE_FEATURE])).toEqual({ request, blobs });
  const legacy = publishForDestination(request, blobs, []);
  expect(legacy.request.files).toEqual([
    { ...toBinary, oldHash: oldText, oldBlob: null },
    { ...toText, newBlob: null },
    shared,
  ]);
  expect([...legacy.blobs.keys()]).toEqual([oldText]);
});

test("note quotes require destination support and retain the original request when supported", () => {
  const request: PublishRequest = {
    reviewKey: "a".repeat(64),
    repo: null,
    branch: null,
    title: "Synthetic",
    base: null,
    head: null,
    topics: [],
    writeup: { overview: "", tldr: "", decisions: null, topics: {} },
    files: [
      {
        path: "src/quoted\u202eline.ts",
        role: "diff",
        flag: null,
        oldPath: null,
        oldBlob: null,
        newBlob: "b".repeat(64),
        notes: [
          { side: "new", start: 1, end: 1, summary: "First" },
          { side: "new", quote: "next", start: 2, end: 2, summary: "Next" },
        ],
      },
    ],
  };
  const blobs = new Map();
  const legacy = () => publishForDestination(request, blobs, [DIFF_IMAGES_FEATURE]);
  expect(legacy).toThrow(CliError);
  expect(legacy).toThrow(
    "Agent note 1 in src/quoted\\u{202e}line.ts: the recense server needs an update to place note quotes.",
  );
  const supported = publishForDestination(request, blobs, [AGENT_NOTE_QUOTES_FEATURE]);
  expect(supported.request).toBe(request);
  expect(supported.blobs).toBe(blobs);
});

const thread = "12345678-1234-4123-8123-123456789abc";
test.each([{ doc: "plan.md", quote: "Review this plan" }, { thread }])(
  "revision news requires destination support for %j",
  (target) => {
    const request: PublishRequest = {
      reviewKey: "a".repeat(64),
      repo: null,
      branch: null,
      title: "Synthetic",
      base: null,
      head: null,
      topics: [],
      files: [{ path: "plan.md", role: "doc", oldPath: null, oldBlob: null, newBlob: "b".repeat(64), flag: null }],
      writeup: {
        overview: "Seeds",
        tldr: "",
        decisions: null,
        topics: {},
        newInRevision: [{ text: "Overview", quote: "Seeds" }],
      },
    };
    const blobs = new Map();
    expect(publishForDestination(request, blobs, []).request).toBe(request);
    request.writeup.newInRevision?.push({ text: "Updated target", ...target }, { text: "Answered comment", thread });
    const legacy = () => publishForDestination(request, blobs, [AGENT_NOTE_QUOTES_FEATURE]);
    expect(legacy).toThrow(CliError);
    expect(legacy).toThrow("writeup.newInRevision.1: the recense server needs an update to jump to a doc or a thread.");
    const supported = publishForDestination(request, blobs, [NEWS_TARGETS_FEATURE]);
    expect(supported.request).toBe(request);
    expect(supported.blobs).toBe(blobs);
  },
);

test("direct publish renders revision news targets and the server advertises support", async () => {
  const f = await directFixture();
  const manifest = PublishManifest.parse(JSON.parse(await readFile(f.manifest, "utf8")));
  manifest.writeup.newInRevision = [
    { text: "Updated plan", doc: "plan.md", quote: "Review this plan" },
    { text: "Answered comment", thread },
  ];
  await writeFile(f.manifest, JSON.stringify(manifest));
  const { result } = await f.publish();
  const reviewer = await f.reviewer();
  const capabilities = Capabilities.parse(await (await reviewer.request("/capabilities")).json());
  expect(capabilities.features).toContain(NEWS_TARGETS_FEATURE);
  expect(capabilities.features).toContain(MEDIA_PINS_FEATURE);
  const view = RevisionView.parse(
    await (await reviewer.request(`/reviews/${result.reviewId}/revisions/${result.revision}`)).json(),
  );
  expect(view.writeup.newInRevision).toMatchObject([{ blockId: expect.stringMatching(/^doc-/) }, { thread }]);
});
