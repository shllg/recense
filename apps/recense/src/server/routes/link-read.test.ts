import { randomUUID } from "node:crypto";
import {
  LINK_READ_MARKDOWN_BYTES,
  LinkRead,
  MachineRegistered,
  PairingCreated,
  PublishResponse,
  type ReviewLink,
  RevisionView,
} from "@recense/contract";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { createToken } from "../auth/tokens.ts";
import { error, mailboxFixture, seedComments } from "../mailbox/test-support.ts";

let f: Awaited<ReturnType<typeof mailboxFixture>>;
beforeEach(async () => {
  f = await mailboxFixture();
  onTestFinished(() => f.cleanup());
});

const topic: ReviewLink = { search: { tab: "writeup", from: 1 }, hash: "#topic-seeds" };
const threadLink = (id: string): ReviewLink => ({ search: { tab: "comments", from: 1 }, hash: `#thread-${id}` });
const passage: ReviewLink = {
  search: { tab: "docs", doc: "plan.html", from: 1, span: "4.5.5.587d6ae6432797c6.525c72ebb1a664cc193beb0a9ae4a7bc" },
  hash: "",
};
async function publish(paragraph = "Seeds need water.", htmlPath = "plan.html") {
  const blob = (body: string) => f.deps.blobs.put(f.ownerId, Buffer.from(body), "text/plain");
  const docs = [
    { path: htmlPath, assets: [], newBlob: await blob("<p>dry <b>seeds</b> grow</p>") },
    { path: "plan.md", newBlob: await blob("# Growth\n\nWater them.") },
  ];
  const body = {
    reviewKey: "b".repeat(64),
    repo: null,
    base: null,
    head: null,
    branch: null,
    title: "Seed review",
    topics: [{ slug: "seeds", title: "Seeds", summary: "Growth rates", importance: 20 }],
    writeup: {
      overview: `# Care\n\n${paragraph}`,
      tldr: "Keep moist",
      decisions: null,
      topics: { seeds: { why: "More seedlings." } },
    },
    files: [
      ...docs.map((d) => ({ ...d, role: "doc", oldPath: null, oldBlob: null, flag: null })),
      ...(htmlPath === "plan.html"
        ? []
        : [
            {
              role: "diff",
              path: htmlPath,
              oldPath: "plan.html",
              status: "renamed",
              oldBlob: docs[0]?.newBlob,
              newBlob: docs[0]?.newBlob,
              flag: null,
            },
          ]),
    ],
  };
  const response = await f.request("/publish", "POST", body, "agent");
  expect(response.status).toBe(200);
  return PublishResponse.parse(await response.json()).reviewId;
}
function read(id: string, link: ReviewLink) {
  return f.request(`/reviews/${id}/read`, "POST", link, "agent");
}
async function result(id: string, link: ReviewLink) {
  const response = await read(id, link);
  expect(response.status).toBe(200);
  return LinkRead.parse(await response.json());
}
test("reads both Markdown sources, a topic, and an HTML passage; follows an older heading into its changed section", async () => {
  const id = await publish();
  const view = RevisionView.parse(await (await f.request(`/reviews/${id}/revisions/1`, "GET")).json());
  const overview = view.writeup.sections.find((s) => s.key === "overview");
  const hash = `#block-${overview?.blocks[0]?.id}`;
  const paragraph = `#block-${overview?.blocks[1]?.id}`;
  expect(await result(id, { ...topic, hash: paragraph })).toMatchObject({
    spot: "paragraph",
    markdown: "Seeds need water.",
  });
  const doc = view.docs.find((d) => d.kind === "markdown");
  expect(
    await result(id, { search: { tab: "docs", doc: "plan.md", from: 1 }, hash: `#block-${doc?.blocks[0]?.id}` }),
  ).toMatchObject({
    spot: "section",
    where: { area: "doc", path: "plan.md" },
    markdown: "# Growth\n\nWater them.",
  });
  expect(await result(id, topic)).toMatchObject({
    spot: "topic",
    markdown: "# Seeds\n\nGrowth rates\n\n## Seeds — Why\n\nMore seedlings.",
  });
  expect(await result(id, passage)).toMatchObject({
    spot: "passage",
    markdown: "seeds",
    where: { area: "doc", path: "plan.html" },
  });
  expect(await publish("Seeds need light.", "care.html")).toBe(id);
  expect(await result(id, passage)).toEqual({
    reviewId: id,
    title: "Seed review",
    linkedRevision: 1,
    latestRevision: 2,
    revision: 2,
    spot: "passage",
    where: { area: "doc", path: "care.html" },
    markdown: "seeds",
  });
  expect(await result(id, { ...topic, hash })).toEqual({
    reviewId: id,
    title: "Seed review",
    linkedRevision: 1,
    latestRevision: 2,
    revision: 2,
    spot: "section",
    where: { area: "writeup", section: "Overview" },
    markdown: "# Care\n\nSeeds need light.",
    note: "The linked section changed since revision 1.",
  });
  expect(await result(id, { ...topic, hash: paragraph })).toMatchObject({ revision: 1, markdown: "Seeds need water." });
});
test("reads the placed thread with replies and unsent comments in insertion order, and reports a lost placement", async () => {
  const t = await f.thread("First **question**");
  await f.send();
  expect(
    (await f.request(`/comments/${t.commentId}/reply`, "POST", { outcome: "explained", body: "Because." }, "agent"))
      .status,
  ).toBe(201);
  await f.comment(t.threadId, "Follow up");
  const link = threadLink(t.threadId);
  const placed = await result(f.reviewId, link);
  expect(placed.where).toEqual({ area: "review" });
  expect(placed.markdown).toContain("the whole review\n\nState: ");
  expect(placed.markdown).toMatch(
    /reviewer\n\nFirst \*\*question\*\*[\s\S]+agent explained.*\n\nBecause\.[\s\S]+reviewer \(unsent\)\n\nFollow up/,
  );
  expect(placed.note).toBeUndefined();
  await f.revision(2);
  expect(await result(f.reviewId, link)).toMatchObject({
    revision: 2,
    where: placed.where,
    markdown: placed.markdown,
    note: "The thread has no place in revision 2.",
  });
});
test("caps multibyte thread Markdown at a whole code point", async () => {
  const { threadId } = await f.thread();
  await seedComments(f, threadId, 120, { body: "🌱".repeat(3000) });
  const linked = await result(f.reviewId, threadLink(threadId));
  expect(linked.truncated).toBe(true);
  expect(Buffer.byteLength(linked.markdown)).toBeLessThanOrEqual(LINK_READ_MARKDOWN_BYTES);
  expect(Buffer.byteLength(linked.markdown)).toBeGreaterThan(LINK_READ_MARKDOWN_BYTES - 4);
  expect(linked.markdown).not.toContain("�");
});
test("owner, review, revision and target bounds use fixed errors", async () => {
  const id = await publish();
  const path = `/reviews/${id}/read`;
  const missing = await read(randomUUID(), topic);
  expect(missing.status).toBe(404);
  const foreign = await f.request(path, "POST", topic, "stranger");
  expect(foreign.status).toBe(404);
  const absent = await missing.json();
  expect(absent).toEqual({ error: { code: "unknown_review", message: "The review was not found." } });
  expect(await foreign.json()).toEqual(absent);
  const wrongThread = await f.thread();
  for (const link of [
    threadLink(randomUUID()),
    threadLink(wrongThread.threadId),
    { ...topic, hash: "#topic-missing" },
    { ...topic, hash: "#block-overview-12345678" },
    { ...topic, search: { tab: "writeup", from: 2 } },
    { ...passage, search: { ...passage.search, span: "4.5.5.0000000000000000.525c72ebb1a664cc193beb0a9ae4a7bc" } },
  ] as ReviewLink[]) {
    const missingSpot = await read(id, link);
    expect(missingSpot.status).toBe(404);
    expect(await missingSpot.json()).toEqual({
      error: { code: "not_found", message: "The resource was not found." },
    });
  }
  await error(await f.request(path, "POST", topic), 403, "forbidden");
  const admin = await createToken(f.db, f.ownerId, "admin", { instanceId: f.instanceId });
  await error(
    await f.app.request(`${f.deps.config.baseUrl}/api/v1${path}`, {
      method: "POST",
      headers: { Host: "127.0.0.1:3636", Authorization: `Bearer ${admin.secret}`, "Content-Type": "application/json" },
      body: JSON.stringify(topic),
    }),
    403,
    "forbidden",
  );
  await error(await f.request(path, "POST", { search: {}, hash: "" }, "agent"), 400, "invalid_request");
  expect((await f.request(`/reviews/${id}/bin`, "POST", {})).status).toBe(204);
  await error(await read(id, topic), 409, "review_in_bin");
});
test("a registered second machine reads the owner's spot but cannot take the first machine's feedback", async () => {
  const id = await publish();
  const pairing = PairingCreated.parse(await (await f.request("/pairings", "POST", { purpose: "machine" })).json());
  const { token } = MachineRegistered.parse(
    await (
      await f.request("/machines", "POST", {
        code: pairing.code,
        instance: { id: randomUUID(), name: "Synthetic laptop" },
      })
    ).json(),
  );
  const request = (action: string, body: unknown) =>
    f.app.request(`${f.deps.config.baseUrl}/api/v1/reviews/${id}/${action}`, {
      method: "POST",
      headers: { Host: "127.0.0.1:3636", Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  expect(LinkRead.parse(await (await request("read", topic)).json())).toEqual(await result(id, topic));
  await error(await request("take", { waitSeconds: 0 }), 404, "unknown_review");
});
