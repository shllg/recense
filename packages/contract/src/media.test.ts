import { describe, expect, test } from "vitest";
import { LIMITS, MEDIA_EXTENSIONS, PublishManifest, PublishRequest, WriteupArea } from "./index.ts";

const writeup = { overview: "![Before](media/a.png)", tldr: "Summary", decisions: null, topics: {} };
const manifest = { version: 1, title: "Synthetic review", topics: [], files: [], writeup };
const request = {
  reviewKey: "a".repeat(64),
  repo: null,
  branch: null,
  title: "Synthetic review",
  base: null,
  head: null,
  topics: [],
  writeup,
  files: [],
};
const image = {
  path: "media/a.png",
  oldPath: null,
  role: "asset",
  oldBlob: null,
  newBlob: "c".repeat(64),
  flag: null,
};
const html = {
  path: "docs/plan.html",
  oldPath: null,
  role: "doc",
  assets: [] as string[],
  oldBlob: null,
  newBlob: "b".repeat(64),
  flag: null,
};

describe("manifest media", () => {
  test("allows raster images and MP4 and WebM recordings", () => {
    expect([...MEDIA_EXTENSIONS].sort()).toEqual(["avif", "gif", "jpeg", "jpg", "mp4", "png", "webm", "webp"]);
    expect(LIMITS.mediaPerRevision).toBe(50);
  });

  test("accepts media with and without a source, in any extension case", () => {
    const media = [
      { path: "png" },
      { path: "demo.mp4" },
      { path: "media/a.png" },
      { path: "media/b.MP4", source: "/tmp/shots/b.mp4" },
    ];
    expect(PublishManifest.parse({ ...manifest, media }).media).toEqual(media);
    expect(PublishManifest.parse(manifest).media).toBeUndefined();
  });

  test.each([
    ["an svg", [{ path: "media/a.svg" }]],
    ["no extension", [{ path: "media/a" }]],
    ["a bare MP4 extension", [{ path: "mp4" }]],
    ["a bare uppercase WebM extension", [{ path: "WEBM" }]],
    ["a dotless name in a folder", [{ path: "dir/mp4" }]],
    ["a script", [{ path: "media/a.js" }]],
    ["a hidden file", [{ path: "media/.a.png" }]],
    ["a hidden folder", [{ path: ".shots/a.png" }]],
    ["a duplicate path", [{ path: "media/a.png" }, { path: "media/a.png" }]],
    ["a colon", [{ path: "media/a:b.png" }]],
    ["a traversal path", [{ path: "../a.png" }]],
    ["a control character in the source", [{ path: "media/a.png", source: "a\u0000.png" }]],
    ["an empty source", [{ path: "media/a.png", source: "" }]],
  ])("refuses %s", (_name, media) => {
    expect(PublishManifest.safeParse({ ...manifest, media }).success).toBe(false);
  });

  test("refuses a media path that is a doc path", () => {
    const files = [{ path: "media/a.png", role: "doc" }];
    expect(PublishManifest.safeParse({ ...manifest, files, media: [{ path: "media/a.png" }] }).success).toBe(false);
    expect(PublishManifest.safeParse({ ...manifest, files, media: [{ path: "media/b.png" }] }).success).toBe(true);
  });

  test("allows a diff file at the same path as media", () => {
    const files = [{ path: "media/a.png", role: "diff" }];
    expect(PublishManifest.safeParse({ ...manifest, files, media: [{ path: "media/a.png" }] }).success).toBe(true);
  });

  test("caps the count", () => {
    const media = (count: number) => Array.from({ length: count }, (_, i) => ({ path: `media/${i}.png` }));
    expect(PublishManifest.safeParse({ ...manifest, media: media(LIMITS.mediaPerRevision) }).success).toBe(true);
    expect(PublishManifest.safeParse({ ...manifest, media: media(LIMITS.mediaPerRevision + 1) }).success).toBe(false);
  });
});

describe("publish request media", () => {
  test("accepts parentless images and recordings", () => {
    expect(PublishRequest.safeParse({ ...request, files: [image] }).success).toBe(true);
    expect(PublishRequest.safeParse({ ...request, files: [{ ...image, path: "shots/B.WEBM" }] }).success).toBe(true);
  });

  test.each(["mp4", "WEBM", "dir/mp4"])("refuses recording path %s in writeups and Markdown docs", (path) => {
    const asset = { ...image, path };
    const markdown = { ...html, path: "plan.md", assets: [] };
    expect(PublishRequest.safeParse({ ...request, files: [asset] }).success).toBe(false);
    expect(
      PublishRequest.safeParse({ ...request, files: [markdown, { ...asset, parent: markdown.path }] }).success,
    ).toBe(false);

    // The Markdown asset list also checks files owned by an HTML doc.
    const htmlDoc = { ...html, path: "plan.html", assets: [path] };
    const files = [htmlDoc, { ...asset, parent: htmlDoc.path }, { ...markdown, assets: [path] }];
    expect(PublishRequest.safeParse({ ...request, files }).error?.issues.map((issue) => issue.message)).toContain(
      "Markdown assets must be visible images or recordings (MP4 or WebM)",
    );
  });

  test("keeps the parent rules for HTML assets", () => {
    const asset = { ...image, path: "docs/a.png", parent: "docs/plan.html" };
    expect(PublishRequest.safeParse({ ...request, files: [{ ...html, assets: ["docs/a.png"] }, asset] }).success).toBe(
      true,
    );
    expect(PublishRequest.safeParse({ ...request, files: [asset] }).success).toBe(false);
  });

  test.each([
    ["an svg", { path: "media/a.svg" }],
    ["a stylesheet", { path: "media/a.css" }],
    ["a hidden path", { path: "media/.a.png" }],
    ["a colon", { path: "media/a:b.png" }],
    ["a topic", { topic: "routing" }],
    ["an asset list", { assets: [] }],
    ["notes", { notes: [] }],
    ["an old blob", { oldBlob: "d".repeat(64) }],
    ["no blob", { newBlob: null }],
    ["a flag", { flag: "binary", newBlob: null }],
  ])("refuses parentless media with %s", (_name, patch) => {
    const topics = [{ slug: "routing", title: "Routing", importance: 20, summary: "A sample router." }];
    expect(PublishRequest.safeParse({ ...request, topics, files: [{ ...image, ...patch }] }).success).toBe(false);
  });

  test("refuses media that an HTML doc lists as its asset", () => {
    const files = [{ ...html, path: "media/plan.html", assets: ["media/a.png"] }, image];
    expect(PublishRequest.safeParse({ ...request, files }).success).toBe(false);
  });

  test("refuses duplicate media paths and media that collide with a doc", () => {
    expect(PublishRequest.safeParse({ ...request, files: [image, image] }).success).toBe(false);
    const doc = { ...html, path: "media/a.png", assets: undefined };
    expect(PublishRequest.safeParse({ ...request, files: [doc, image] }).success).toBe(false);
  });

  test("caps parentless assets per request", () => {
    const files = (count: number) => Array.from({ length: count }, (_, i) => ({ ...image, path: `media/${i}.png` }));
    expect(PublishRequest.safeParse({ ...request, files: files(LIMITS.mediaPerRevision) }).success).toBe(true);
    expect(PublishRequest.safeParse({ ...request, files: files(LIMITS.mediaPerRevision + 1) }).success).toBe(false);
  });
});

describe("writeup image pins", () => {
  const point = { x: 0, y: 65535, note: "Title" };
  const entry = { path: image.path, pins: [point] };

  test("accepts points and rectangles, trimming the note", () => {
    const box = { ...point, width: 1, height: 65535, note: "  Save bar  " };
    const media = [{ ...entry, pins: [point, box] }];
    expect(PublishManifest.parse({ ...manifest, media }).media?.[0]?.pins).toEqual([
      point,
      { ...box, note: "Save bar" },
    ]);
    expect(PublishRequest.parse({ ...request, files: [image], mediaPins: media }).mediaPins?.[0]?.pins).toHaveLength(2);
  });

  test("rejects malformed, empty and oversized lists and recording pins", () => {
    const parse = (pins: unknown[], path = image.path) =>
      PublishManifest.safeParse({ ...manifest, media: [{ path, pins }] });
    for (const patch of [
      { x: -1 },
      { y: 65536 },
      { x: 0.1 },
      { width: 1 },
      { height: 1 },
      { width: 0, height: 2 },
      { extra: true },
    ]) {
      expect(parse([{ ...point, ...patch }]).success).toBe(false);
    }
    for (const note of [
      "",
      "  ",
      "x".repeat(201),
      "a\nb",
      "a\t",
      "\rtitle",
      "a\u007f",
      "b\u009b",
      "c\u2028d",
      "\u0000",
    ]) {
      expect(parse([{ ...point, note }]).success).toBe(false);
    }
    expect(parse([]).success).toBe(false);
    expect(parse(Array(9).fill(point)).success).toBe(true);
    expect(parse(Array(10).fill(point)).success).toBe(false);
    expect(parse([point], "demo.mp4").error?.issues[0]?.message).toBe("pins apply only to images");
  });

  test.each(["\u202e", "\u200b", "\u3164", "\ud800", "\ufeff"])(
    "rejects invisible or malformed note text %j",
    (char) => {
      const mediaPins = [{ ...entry, pins: [{ ...point, note: `${char}Title` }] }];
      expect(PublishManifest.safeParse({ ...manifest, media: mediaPins }).success).toBe(false);
      expect(PublishRequest.safeParse({ ...request, files: [image], mediaPins }).success).toBe(false);
    },
  );

  test.each(["\u034f", "\ufe0f", "\u{e0100}", "\u034f \ufe0f"])(
    "rejects a pin note of only default-ignorable marks and spaces %j without changing writeup areas",
    (note) => {
      const mediaPins = [{ ...entry, pins: [{ ...point, note }] }];
      expect(PublishManifest.safeParse({ ...manifest, media: mediaPins }).success).toBe(false);
      expect(PublishRequest.safeParse({ ...request, files: [image], mediaPins }).success).toBe(false);
      expect(WriteupArea.safeParse(note).success).toBe(true);
    },
  );

  test("keeps an emoji variation selector in a visible pin note", () => {
    const note = "Save moved \u2714\ufe0f";
    const mediaPins = [{ ...entry, pins: [{ ...point, note }] }];
    expect(PublishManifest.parse({ ...manifest, media: mediaPins }).media).toEqual(mediaPins);
    expect(PublishRequest.parse({ ...request, files: [image], mediaPins }).mediaPins).toEqual(mediaPins);
  });

  test("requires unique paths of parentless image assets", () => {
    const parse = (files: unknown[], mediaPins: unknown[] = [entry]) =>
      PublishRequest.safeParse({ ...request, files, mediaPins });
    for (const result of [
      parse([]),
      parse([{ ...image, role: "diff" }]),
      parse([{ ...image, path: "demo.mp4" }], [{ ...entry, path: "demo.mp4" }]),
      parse([
        { ...html, path: "plan.html", assets: [image.path] },
        { ...image, parent: "plan.html" },
      ]),
      parse([image], [entry, entry]),
    ])
      expect(result.error?.issues.map((issue) => issue.message)).toContain("pins name a media image of this revision");
    expect(parse([image], [{ ...entry, extra: true }]).success).toBe(false);
  });
});
