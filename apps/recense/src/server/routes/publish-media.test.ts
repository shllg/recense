import { type PublishFile, PublishResponse, RevisionView } from "@recense/contract";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import { blobs, files, reviews, revisions, writeups } from "../../db/schema.ts";
import { mp4, webm } from "../../test/recording.ts";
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

test.each([
  ["clip.MP4", mp4, webm],
  ["clip.webm", webm, mp4],
] as const)("direct publish checks the signature of writeup recording %s", async (path, valid, invalid) => {
  const blob = (bytes: Buffer) => f.deps.blobs.put(f.ownerId, bytes, "application/octet-stream");
  const asset = {
    role: "asset",
    path,
    newBlob: await blob(invalid),
    flag: null,
    oldBlob: null,
    oldPath: null,
  } as const;
  const overview = `![Clip](${path})`;
  const response = await publishFiles([asset], overview);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    error: { code: "invalid_request", message: `Invalid recording signature in ${path}.` },
  });
  expect((await publishFiles([{ ...asset, newBlob: await blob(valid) }], overview)).status).toBe(200);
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
