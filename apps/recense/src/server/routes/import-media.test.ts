import { createHash, randomUUID } from "node:crypto";
import { ImportBundle, LIMITS, PublishResponse, RevisionView } from "@recense/contract";
import { and, eq } from "drizzle-orm";
import { expect, onTestFinished, test, vi } from "vitest";
import { files, revisions, writeups } from "../../db/schema.ts";
import { STAGE_PIN_MS } from "../../store/blobs.ts";
import { classicPdf } from "../../test/pdf.ts";
import { avifNamedMp4, matroska, mp4, webm } from "../../test/recording.ts";
import * as prepare from "../import/prepare.ts";
import { error } from "../mailbox/test-support.ts";
import { bundle, importFixture, required } from "./import-test-support.ts";

async function pinnedShot(f: Awaited<ReturnType<typeof importFixture>>) {
  const path = "shot.png";
  const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000040000000200806000000", "hex");
  const newBlob = await f.deps.blobs.put(f.ownerId, png, "image/png");
  const mediaPins = [
    {
      path,
      pins: [
        { x: 65, y: 0, note: "Outside" },
        { x: 32, y: 8, note: "Title" },
      ],
    },
  ];
  const writeup = { overview: "![Shot](shot.png)", tldr: "", decisions: null, topics: {} };
  return {
    path,
    png,
    newBlob,
    request: {
      reviewKey: "d".repeat(64),
      repo: null,
      branch: null,
      title: "Save",
      base: null,
      head: null,
      topics: [],
      writeup,
      mediaPins,
      files: [{ path, role: "asset", oldPath: null, oldBlob: null, newBlob, flag: null }],
    },
  };
}

test("publish and import charge the stored writeup including metadata and measured pin sizes", async () => {
  const f = await importFixture();
  onTestFinished(() => f.cleanup());
  const { path, png, newBlob, request } = await pinnedShot(f);
  const { writeup, mediaPins } = request;
  const links = [{ url: "https://example.test/save", label: "Save ✓" }];
  const mediaPinSizes = [{ path, width: 64, height: 32 }];
  const source = Buffer.from(JSON.stringify({ ...writeup, links, mediaPins, mediaPinSizes }));
  const sourceBlob = createHash("sha256").update(source).digest("hex");
  const publish = () => f.request("/publish", "POST", { ...request, links }, "agent");
  const limit = LIMITS.revisionBytes;
  const total = source.length + png.length;
  try {
    Object.assign(LIMITS, { revisionBytes: total - 1 });
    await error(await publish(), 413, "too_large");
    expect(await f.deps.blobs.has(f.ownerId, sourceBlob)).toBe(false);

    Object.assign(LIMITS, { revisionBytes: total + 1 });
    expect((await publish()).status).toBe(200);
    const input = ImportBundle.parse(await bundle(f));
    required(input.writeups[0]).sourceBlob = sourceBlob;
    input.files[0] = { ...required(input.files[0]), path, role: "asset", newBlob };
    expect((await f.importRequest("/import", input)).status).toBe(201);
  } finally {
    Object.assign(LIMITS, { revisionBytes: limit });
  }
});

test("import charges pin sizes measured from the live image when the incoming writeup lacks them", async () => {
  const f = await importFixture();
  onTestFinished(() => f.cleanup());
  const { path, png, newBlob, request } = await pinnedShot(f);
  expect((await f.request("/publish", "POST", request, "agent")).status).toBe(200);
  const source = { ...request.writeup, mediaPins: request.mediaPins };
  const incoming = Buffer.from(JSON.stringify(source));
  const mediaPinSizes = [{ path, width: 64, height: 32 }];
  const regeneratedBytes = Buffer.byteLength(JSON.stringify({ ...source, mediaPinSizes }));
  const input = ImportBundle.parse(await bundle(f));
  required(input.writeups[0]).sourceBlob = await f.deps.blobs.put(f.ownerId, incoming, "application/json");
  input.files[0] = { ...required(input.files[0]), path, role: "asset", newBlob };
  const limit = LIMITS.revisionBytes;
  try {
    Object.assign(LIMITS, { revisionBytes: incoming.length + png.length });
    await error(await f.importRequest("/import", input), 413, "too_large");

    Object.assign(LIMITS, { revisionBytes: regeneratedBytes + png.length });
    expect((await f.importRequest("/import", input)).status).toBe(201);
  } finally {
    Object.assign(LIMITS, { revisionBytes: limit });
  }
});

test.each([false, true])("hub import preserves pin notes and their threads (removed: %s)", async (removed) => {
  const f = await importFixture();
  onTestFinished(() => f.cleanup());
  const clock = vi.spyOn(Date, "now").mockImplementation(f.deps.now);
  onTestFinished(() => clock.mockRestore());
  const { path, newBlob, request } = await pinnedShot(f);
  const { writeup, mediaPins } = request;
  const publish = await f.request("/publish", "POST", request, "agent");
  expect(publish.status).toBe(200);
  const published = PublishResponse.parse(await publish.json());
  expect(published.droppedPins).toEqual([{ path, pin: 1, reason: "outside" }]);
  const stored = required(
    await f.db.read((q) =>
      q
        .select({ source: writeups.sourceBlob, rendered: writeups.renderedBlob })
        .from(writeups)
        .innerJoin(revisions, and(eq(writeups.ownerId, revisions.ownerId), eq(writeups.revisionId, revisions.id)))
        .where(and(eq(writeups.ownerId, f.ownerId), eq(revisions.reviewId, published.reviewId)))
        .get(),
    ),
  );
  const read = async (hash: string) => {
    const bytes = await f.deps.blobs.get(f.ownerId, hash);
    if (!bytes) throw new Error("Missing writeup blob");
    return JSON.parse(new TextDecoder().decode(bytes));
  };
  const source = await read(stored.source);
  const rendered = await read(stored.rendered);
  expect(rendered).not.toHaveProperty("mediaPins");
  expect(rendered).not.toHaveProperty("mediaPinSizes");
  const view = async (id: string) =>
    RevisionView.parse(await (await f.request(`/reviews/${id}/revisions/1`, "GET")).json());
  const original = required((await view(published.reviewId)).writeup.sections[0]?.blocks[0]);
  expect(original.html).toContain('data-recense-pin="50 25 0 0" data-recense-pin-number="2"');
  if (removed) {
    f.advance(8 * 86_400_000);
    const response = await f.request("/storage/media-removal", "POST", { kind: "media", olderThanDays: 7 });
    expect(await response.json()).toMatchObject({ files: 1, writeups: 1 });
    expect(await f.deps.blobs.has(f.ownerId, newBlob)).toBe(false);
  }
  const input = ImportBundle.parse(await bundle(f));
  // Live bytes take precedence over any dimensions supplied in an imported source.
  required(input.writeups[0]).sourceBlob = removed
    ? stored.source
    : await f.deps.blobs.put(
        f.ownerId,
        Buffer.from(JSON.stringify({ ...source, mediaPinSizes: [{ path, width: 1, height: 1 }] })),
        "application/json",
      );
  const start = original.text.indexOf("Title");
  required(input.threads[0]).target = {
    kind: "writeup-span",
    blockId: original.id,
    quote: "Title",
    prefix: original.text.slice(0, start),
    suffix: "",
  };
  // A malformed optional extension in another source must not prevent import.
  required(input.writeups[1]).sourceBlob = await f.deps.blobs.put(
    f.ownerId,
    Buffer.from(JSON.stringify({ ...writeup, overview: "Later", mediaPins: [{ path, pins: [] }] })),
    "application/json",
  );
  input.files.push({
    ...required(input.files[0]),
    id: randomUUID(),
    ord: 1,
    path,
    role: "asset",
    ...(removed ? { newBlob: null, removedBlob: newBlob, removedAt: f.deps.now() } : { newBlob }),
  });
  expect((await f.importRequest("/import", input)).status).toBe(201);
  const imported = await view(input.review.id);
  const block = imported.writeup.sections[0]?.blocks[0];
  expect(block).toEqual(removed ? (await view(published.reviewId)).writeup.sections[0]?.blocks[0] : original);
  expect(block).toMatchObject({ id: original.id, text: original.text });
  expect(imported.threads[0]?.placement).toEqual({
    status: "placed",
    location: { kind: "writeup-span", blockId: original.id, start, end: start + 5 },
  });
  expect(source).toEqual({ ...writeup, mediaPins, mediaPinSizes: [{ path, width: 64, height: 32 }] });
});

test("import ignores invalid sizes and never sizes live images from the source, even with unreadable bytes", async () => {
  const f = await importFixture();
  onTestFinished(() => f.cleanup());
  const input = ImportBundle.parse(await bundle(f));
  const path = "shot.png";
  const newBlob = await f.deps.blobs.put(f.ownerId, Buffer.from("unreadable"), "image/png");
  const mediaPins = [{ path, pins: [{ x: 1, y: 1, note: "Title" }] }];
  for (const [index, row] of input.writeups.entries()) {
    const mediaPinSizes = [{ path, width: 64, height: 32 }];
    if (index) mediaPinSizes.push({ path: "bad.png", width: 65536, height: 32 });
    const source = { overview: "![Shot](shot.png)", tldr: "", decisions: null, topics: {}, mediaPins, mediaPinSizes };
    row.sourceBlob = await f.deps.blobs.put(f.ownerId, Buffer.from(JSON.stringify(source)), "application/json");
    input.files.push({
      ...required(input.files[0]),
      id: randomUUID(),
      revisionId: row.revisionId,
      ord: 1,
      path,
      role: "asset",
      ...(index ? { newBlob: null, removedBlob: newBlob, removedAt: f.deps.now() } : { newBlob }),
    });
  }
  expect((await f.importRequest("/import", input)).status).toBe(201);
  for (const { seq } of input.revisions) {
    const revision = await f.request(`/reviews/${input.review.id}/revisions/${seq}`, "GET");
    const block = RevisionView.parse(await revision.json()).writeup.sections[0]?.blocks[0];
    expect(block?.text).toBe("Shot");
    expect(block?.html).not.toContain("recense-media-sized");
  }
});

test("a prepared attach import commits its recording after media removal marks the only other reference", async () => {
  const f = await importFixture();
  onTestFinished(() => f.cleanup());
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  vi.spyOn(Date, "now").mockImplementation(f.deps.now);
  const { ownerId, deps } = f;
  const hash = await deps.blobs.put(ownerId, mp4, "video/mp4");
  await f.db.query((q) =>
    q.insert(files).values({
      ownerId,
      revisionId: f.revisionId,
      path: "old.mp4",
      role: "asset",
      mediaType: "video/mp4",
      ord: 0,
      newBlob: hash,
    }),
  );
  f.advance(7 * 86_400_000 + 1);
  const input = ImportBundle.parse(await bundle(f));
  input.files.push({
    ...required(input.files[0]),
    id: randomUUID(),
    role: "asset",
    path: "clip.mp4",
    ord: 1,
    newBlob: hash,
  });
  expect(deps.blobs.leased(ownerId, hash)).toBe(false);
  const remove = () => f.request("/storage/media-removal", "POST", { kind: "recordings", olderThanDays: 7 });
  const prepareImport = prepare.prepareImport;
  let removal: Response | undefined;
  vi.spyOn(prepare, "prepareImport").mockImplementationOnce(async (...args) => {
    const prepared = await prepareImport(...args);
    removal = await remove();
    return prepared;
  });
  const imported = await f.importRequest("/import", input);
  expect(await removal?.json()).toEqual({ files: 1, writeups: 1, bytes: 0 });
  expect(imported.status).toBe(201);
  f.advance(STAGE_PIN_MS);
  expect(await (await remove()).json()).toEqual({ files: 0, writeups: 0, bytes: 0 });
  expect(await deps.blobs.get(ownerId, hash)).toEqual(new Uint8Array(mp4));
});

test("imports a historical revision with an extension-only media path", async () => {
  const f = await importFixture();
  onTestFinished(() => f.cleanup());
  const input = ImportBundle.parse(await bundle(f));
  const doc = required(input.files[0]);
  doc.path = "plan.md";
  doc.newBlob = await f.deps.blobs.put(f.ownerId, Buffer.from("![Shot](png)"), "text/markdown");
  const asset = {
    ...doc,
    role: "asset" as const,
    id: randomUUID(),
    ord: 1,
    path: "png",
    newBlob: await f.deps.blobs.put(f.ownerId, Buffer.from("89504e470d0a1a0a", "hex"), "image/png"),
  };
  input.files.push(asset);
  input.docAssets.push({ revisionId: doc.revisionId, docId: doc.id, assetId: asset.id });
  expect((await f.importRequest("/import", input)).status).toBe(201);
  const revision = await f.request(`/reviews/${input.review.id}/revisions/1`, "GET");
  expect(revision.status).toBe(200);
  expect(RevisionView.parse(await revision.json()).files.map((file) => file.path)).toContain("plan.md");
});

test.each([
  ["WebM", "clip.mp4", mp4, webm],
  ["MP4", "clip.webm", webm, mp4],
] as const)("hub import refuses %s bytes in Markdown doc asset %s", async (_format, path, valid, invalid) => {
  const f = await importFixture();
  onTestFinished(() => f.cleanup());
  const input = ImportBundle.parse(await bundle(f));
  const doc = required(input.files[0]);
  doc.path = "plan.md";
  doc.newBlob = await f.deps.blobs.put(f.ownerId, Buffer.from(`![Clip](${path})`), "text/markdown");
  const blob = (bytes: Buffer) => f.deps.blobs.put(f.ownerId, bytes, "application/octet-stream");
  const asset = {
    ...doc,
    id: randomUUID(),
    role: "asset" as const,
    path,
    parentDocId: doc.id,
    ord: 1,
    newBlob: await blob(invalid),
  };
  input.files.push(asset);
  input.docAssets.push({ revisionId: doc.revisionId, docId: doc.id, assetId: asset.id });
  const response = await f.importRequest("/import", input);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    error: { code: "invalid_request", message: `Invalid recording signature in ${path}.` },
  });
  asset.newBlob = await blob(valid);
  expect((await f.importRequest("/import", input)).status).toBe(201);
});

test("hub import accepts recordings published before the major brand and DocType checks", async () => {
  const f = await importFixture();
  onTestFinished(() => f.cleanup());
  const input = ImportBundle.parse(await bundle(f));
  const doc = required(input.files[0]);
  const recordings = [
    ["clip.mp4", avifNamedMp4],
    ["clip.webm", matroska],
    ["quicktime.mp4", Buffer.from("\0\0\0\x14ftypqt  \0\0\0\0qt  ")],
  ] as const;
  for (const [path, bytes] of recordings) {
    input.files.push({
      ...doc,
      id: randomUUID(),
      role: "asset",
      path,
      ord: input.files.length,
      newBlob: await f.deps.blobs.put(f.ownerId, bytes, "application/octet-stream"),
    });
  }
  expect((await f.importRequest("/import", input)).status).toBe(201);
});

test("imports previously published writeups with unlisted images unchanged", async () => {
  const f = await importFixture();
  onTestFinished(() => f.cleanup());
  const input = await bundle(f);
  const sourceBlob = await f.deps.blobs.put(
    f.ownerId,
    Buffer.from(
      JSON.stringify({
        overview: "Screenshot: ![Before](media/missing.png)",
        tldr: "",
        decisions: null,
        topics: {},
      }),
    ),
    "application/json",
  );
  for (const writeup of input.writeups) writeup.sourceBlob = sourceBlob;
  expect((await f.importRequest("/import", input)).status).toBe(201);
  for (const { seq } of input.revisions) {
    const response = await f.request(`/reviews/${input.review.id}/revisions/${seq}`, "GET");
    expect(response.status).toBe(200);
    const view = RevisionView.parse(await response.json());
    expect(view.writeup.sections.find((section) => section.key === "overview")?.blocks[0]?.html).toBe(
      '<p>Screenshot: <img alt="Before"></p>',
    );
  }
});

test("hub placement checks a PDF thread against the page count read from each revision", async () => {
  const f = await importFixture();
  onTestFinished(() => f.cleanup());
  const input = ImportBundle.parse(await bundle(f));
  const target = { kind: "pdf-page", path: "spec.pdf", page: 3 } as const;
  required(input.threads[0]).target = target;
  for (const [index, revision] of input.revisions.entries()) {
    const newBlob = await f.deps.blobs.put(f.ownerId, classicPdf({ count: 3 - index }), "application/pdf");
    input.files.push({
      ...required(input.files[0]),
      id: randomUUID(),
      revisionId: revision.id,
      path: target.path,
      role: "asset",
      ord: 1,
      newBlob,
    });
  }
  expect((await f.importRequest("/import", input)).status).toBe(201);
  for (const seq of [1, 2]) {
    const revision = await f.request(`/reviews/${input.review.id}/revisions/${seq}`, "GET");
    const view = RevisionView.parse(await revision.json());
    expect(view.threads[0]?.placement).toEqual(
      seq === 1 ? { status: "placed", location: target } : { status: "unplaced", reason: "block-gone" },
    );
  }
});

test("hub import verifies every PDF signature and derives its stored metadata", async () => {
  const f = await importFixture();
  onTestFinished(() => f.cleanup());
  const input = ImportBundle.parse(await bundle(f));
  const file = { ...required(input.files[0]), id: randomUUID(), path: "spec.pdf", role: "asset" as const, ord: 1 };
  input.files.push(file);
  const invalid = await f.importRequest("/import", input);
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toMatchObject({
    error: { code: "invalid_request", message: "Invalid PDF signature in spec.pdf." },
  });
  const bytes = classicPdf({ count: 18 });
  file.newBlob = await f.deps.blobs.put(f.ownerId, bytes, "application/octet-stream");
  expect((await f.importRequest("/import", input)).status).toBe(201);
  const revision = await f.request(`/reviews/${input.review.id}/revisions/1`, "GET");
  expect(RevisionView.parse(await revision.json()).resources).toEqual([
    { path: "spec.pdf", title: "Synthetic spec", pages: 18, bytes: bytes.length, url: `/api/v1/media/${file.newBlob}` },
  ]);
});
