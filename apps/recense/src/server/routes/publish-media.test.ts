import { ErrorBody, LIMITS, type PublishFile, PublishResponse, RevisionView } from "@recense/contract";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { blobs, files, reviews, revisions, writeups } from "../../db/schema.ts";
import { classicPdf } from "../../test/pdf.ts";
import { avifNamedMp4, matroska, mp4, webm } from "../../test/recording.ts";
import { mailboxFixture } from "../mailbox/test-support.ts";

let f: Awaited<ReturnType<typeof mailboxFixture>>;
beforeEach(async () => {
  f = await mailboxFixture();
});
afterEach(async () => {
  await f.cleanup();
});

// Synthetic PNG headers that differ in one trailing byte.
const png = (tail: string) =>
  Buffer.from(`89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489${tail}`, "hex");

test.each([false, true])(
  "unlisted writeup media refuses without storing rows (existing review: %s)",
  async (existing) => {
    const newBlob = await f.deps.blobs.put(f.ownerId, png("00"), "image/png");
    const docBlob = await f.deps.blobs.put(f.ownerId, Buffer.from("# Synthetic doc"), "text/markdown");
    const snapshot = () =>
      Promise.all(
        [reviews, revisions, files, writeups, blobs].map((table) =>
          f.db.read((q) => q.select().from(table).where(eq(table.ownerId, f.ownerId))),
        ),
      );
    const before = await snapshot();
    const response = await f.request(
      "/publish",
      "POST",
      {
        ...(existing ? { reviewId: f.reviewId } : {}),
        reviewKey: "b".repeat(64),
        repo: null,
        branch: null,
        title: "Synthetic refused review",
        base: null,
        head: null,
        topics: [],
        writeup: { overview: "![Before](media/missing.png)", tldr: "", decisions: null, topics: {} },
        files: [
          { path: "media/listed.png", role: "asset", oldPath: null, oldBlob: null, newBlob, flag: null },
          { path: "doc.md", role: "doc", oldPath: null, oldBlob: null, newBlob: docBlob, flag: null },
        ],
      },
      "agent",
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "invalid_request", message: "A writeup image path is not listed under media." },
    });
    expect(await snapshot()).toEqual(before);
  },
);

test("listed writeup media publishes and serves its bytes to the reviewer", async () => {
  const bytes = png("00");
  const result = await publish(bytes);
  const response = await f.request(`/media/${result.newBlob}`, "GET");
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("image/png");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
});

function publishFiles(files: PublishFile[], overview: string, reviewId?: string) {
  return f.request(
    "/publish",
    "POST",
    {
      reviewId,
      reviewKey: "b".repeat(64),
      repo: null,
      branch: null,
      title: "Synthetic",
      base: null,
      head: null,
      topics: [],
      writeup: { overview, tldr: "Unchanged summary.", decisions: null, topics: {} },
      files,
    },
    "agent",
  );
}

async function recordingAsset(path: string, bytes: Buffer): Promise<PublishFile> {
  return {
    role: "asset",
    path,
    newBlob: await f.deps.blobs.put(f.ownerId, bytes, "application/octet-stream"),
    flag: null,
    oldBlob: null,
    oldPath: null,
  };
}

test.each([
  ["WebM", "clip.MP4", mp4, webm],
  ["MP4", "clip.webm", webm, mp4],
  ["AVIF", "clip.mp4", mp4, avifNamedMp4],
  ["Matroska", "clip.webm", webm, matroska],
] as const)("direct publish refuses %s bytes in writeup recording %s", async (_format, path, valid, invalid) => {
  const overview = `![Clip](${path})`;
  const response = await publishFiles([await recordingAsset(path, invalid)], overview);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    error: { code: "invalid_request", message: `Invalid recording signature in ${path}.` },
  });
  expect((await publishFiles([await recordingAsset(path, valid)], overview)).status).toBe(200);
});

test("direct publish accepts a WebM DocType after the four EBML version children", async () => {
  const header = Buffer.concat([
    Buffer.from("1a45dfa3974286810142f7810142f2810442f38108", "hex"),
    Buffer.from("428284", "hex"),
    Buffer.from("webm"),
  ]);
  const asset = await recordingAsset("clip.webm", header);
  expect((await publishFiles([asset], "![Clip](clip.webm)")).status).toBe(200);
});

test("direct publish checks recordings owned by a Markdown doc even without an asset list", async () => {
  const doc: PublishFile = {
    role: "doc",
    path: "docs/demo.md",
    newBlob: await f.deps.blobs.put(f.ownerId, Buffer.from("# Demo"), "text/markdown"),
    oldBlob: null,
    oldPath: null,
    flag: null,
  };
  const path = "docs/clip.mp4";
  const publishClip = async (bytes: Buffer) =>
    publishFiles([doc, { ...(await recordingAsset(path, bytes)), parent: doc.path }], "Review the doc.");
  const response = await publishClip(webm);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    error: { code: "invalid_request", message: `Invalid recording signature in ${path}.` },
  });
  expect((await publishClip(mp4)).status).toBe(200);
});

test("direct publish checks a shared recording blob once per extension", async () => {
  const asset = await recordingAsset("first.mp4", mp4);
  const open = vi.spyOn(f.deps.blobs, "open");
  const response = await publishFiles(
    [asset, { ...asset, path: "second.MP4" }, { ...asset, path: "third.webm" }],
    "Review the recordings.",
  );
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    error: { code: "invalid_request", message: "Invalid recording signature in third.webm." },
  });
  expect(open.mock.calls.filter(([, hash]) => hash === asset.newBlob)).toHaveLength(2);
});

test("a signature refusal keeps both ends of a long recording path within the message budget", async () => {
  const folder = "a".repeat(200);
  const path = `recordings/${Array(10).fill(folder).join("/")}/demo.mp4`;
  const response = await publishFiles([await recordingAsset(path, webm)], "Review the recording.");
  expect(response.status).toBe(400);
  const { error } = ErrorBody.parse(await response.json());
  expect(error.code).toBe("invalid_request");
  expect(error.message).toMatch(/^Invalid recording signature in recordings\/[^…]+…[^…]+\/demo\.mp4\.$/);
  expect(error.message.length).toBeLessThanOrEqual(LIMITS.errorMessageChars);
});

test("HTML assets keep their own rules until a Markdown doc also lists the recording", async () => {
  const path = "clips/demo.mp4";
  const newBlob = await f.deps.blobs.put(f.ownerId, Buffer.from("synthetic"), "text/plain");
  const html: PublishFile = {
    role: "doc",
    path: "demo.html",
    newBlob,
    oldBlob: null,
    oldPath: null,
    flag: null,
    assets: [path],
  };
  const markdown = { ...html, path: "demo.md" };
  const asset = { role: "asset", path, newBlob, oldBlob: null, oldPath: null, flag: null, parent: html.path } as const;
  expect((await publishFiles([html, asset], "Review the doc.")).status).toBe(200);
  const response = await publishFiles([html, asset, markdown], "Review the docs.");
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    error: { code: "invalid_request", message: `Invalid recording signature in ${path}.` },
  });
});

async function publish(bytes: Buffer, reviewId?: string) {
  const newBlob = await f.deps.blobs.put(f.ownerId, bytes, "image/png");
  const response = await publishFiles(
    [{ path: "media/a.png", role: "asset", oldPath: null, oldBlob: null, newBlob, flag: null }],
    "![Before](media/a.png)",
    reviewId,
  );
  expect(response.status).toBe(200);
  const published = PublishResponse.parse(await response.json());
  return { reviewId: published.reviewId, newBlob };
}
async function view(reviewId: string, seq: number) {
  return RevisionView.parse(await (await f.request(`/reviews/${reviewId}/revisions/${seq}`, "GET")).json());
}
const imageBlock = (revision: RevisionView) => {
  const block = revision.writeup.sections.flatMap((s) => s.blocks).find((b) => b.html.includes("recense-media"));
  if (!block) throw new Error("Missing image block");
  return block;
};

test("a re-shot image at the same path gets a new block id and is listed as changed", async () => {
  const first = await publish(png("00"));
  await publish(png("01"), first.reviewId);
  const [one, two] = [await view(first.reviewId, 1), await view(first.reviewId, 2)];
  expect(imageBlock(one).html).toContain(`/api/v1/media/${first.newBlob}`);
  expect(imageBlock(two).id).not.toBe(imageBlock(one).id);
  expect(two.changedBlocks).toContainEqual({ blockId: imageBlock(two).id, revision: 2 });
});

test("the same bytes at the same path keep the block id and list nothing as changed", async () => {
  const first = await publish(png("00"));
  await publish(png("00"), first.reviewId);
  const [one, two] = [await view(first.reviewId, 1), await view(first.reviewId, 2)];
  expect(imageBlock(two).id).toBe(imageBlock(one).id);
  expect(two.changedBlocks.map((c) => c.blockId)).not.toContain(imageBlock(two).id);
});

test("a span comment on the caption survives a re-shot image with the same caption", async () => {
  const first = await publish(png("00"));
  const one = await view(first.reviewId, 1);
  const before = imageBlock(one);
  const created = await f.request(`/reviews/${first.reviewId}/threads`, "POST", {
    revision: 1,
    target: { kind: "writeup-span", blockId: before.id, quote: "Before", prefix: "", suffix: "" },
    body: "Which shot is this?",
  });
  expect(created.status).toBe(201);
  await publish(png("01"), first.reviewId);
  const two = await view(first.reviewId, 2);
  const after = imageBlock(two);
  expect(after.id).not.toBe(before.id);
  expect(two.threads).toHaveLength(1);
  // The placement is recorded as it is for any changed block with the same quote text.
  expect(two.threads[0]?.placement).toMatchObject({ status: "placed" });
  expect(JSON.stringify(two.threads[0]?.placement)).toContain(after.id);
});

test("a published image's block carries the pixel size read from its bytes", async () => {
  const first = await publish(png("00"));
  const html = imageBlock(await view(first.reviewId, 1)).html;
  expect(html).toContain('width="1" height="1"');
  expect(html).toContain('<span class="recense-media recense-media-sized">');
});

test("bytes that are not a readable image render without a size", async () => {
  const first = await publish(Buffer.from("not an image"));
  const html = imageBlock(await view(first.reviewId, 1)).html;
  expect(html).toContain(`/api/v1/media/${first.newBlob}`);
  expect(html).not.toMatch(/width=|height=/);
  expect(html).not.toContain("recense-media-sized");
});

test("serves a review PDF as an owner-scoped attachment and rewrites document links", async () => {
  const bytes = classicPdf();
  const resource = await recordingAsset("spec.pdf", bytes);
  const doc = {
    ...(await recordingAsset("docs/read.md", Buffer.from("[Spec](../spec.pdf#part)\n\n![Spec](../spec.pdf)"))),
    role: "doc" as const,
  };
  const response = await publishFiles([resource, doc], "[Spec](spec.pdf)");
  expect(response.status).toBe(200);
  const { reviewId, revision } = PublishResponse.parse(await response.json());
  const read = await view(reviewId, revision);
  expect(read.resources).toEqual([
    {
      path: "spec.pdf",
      pages: 3,
      title: "Synthetic spec",
      bytes: bytes.length,
      url: `/api/v1/media/${resource.newBlob}`,
    },
  ]);
  const href = 'href="?tab=docs&#x26;doc=spec.pdf"';
  expect(
    read.writeup.sections
      .flatMap((s) => s.blocks)
      .map((b) => b.html)
      .join(""),
  ).toContain(href);
  const md = read.docs[0];
  if (md?.kind !== "markdown") throw new Error("Missing Markdown doc");
  expect(md.blocks[0]?.html).toContain(href);
  expect(md.blocks[0]).not.toHaveProperty("pdfCard");
  expect(md.blocks[1]).toMatchObject({ kind: "paragraph", text: "spec.pdf", pdfCard: true });
  const path = `/media/${resource.newBlob}`;
  const download = await f.request(path, "GET");
  expect(download.headers.get("content-disposition")).toBe("attachment");
  expect(download.headers.get("content-type")).toBe("application/pdf");
  expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);
  expect((await f.request(path, "GET", undefined, "foreign")).status).toBe(404);
});

test("publishing refuses an invalid or oversized PDF", async () => {
  const invalid = await publishFiles([await recordingAsset("spec.pdf", Buffer.from("other"))], "Spec");
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toMatchObject({
    error: { code: "invalid_request", message: "Invalid PDF signature in spec.pdf." },
  });
  const file = await recordingAsset("spec.pdf", classicPdf());
  await f.db.query((q) =>
    q
      .update(blobs)
      .set({ size: LIMITS.assetBytes + 1 })
      .where(and(eq(blobs.ownerId, f.ownerId), eq(blobs.sha256, file.newBlob ?? ""))),
  );
  expect((await publishFiles([file], "Spec")).status).toBe(413);
});
