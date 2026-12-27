import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  Capabilities,
  ClearContributorResult,
  ContributionResult,
  DeviceList,
  GrantIssued,
  GrantList,
  ItemQueryResult,
  ItemRead,
  LEASE_SECONDS,
  LIMITS,
  LinkRead,
  PublishResponse,
  type ReviewEvent,
  RevisionView,
  SECOND_OPINION_FEATURE,
  WaitResult,
} from "@recense/contract";
import { and, count, eq, inArray } from "drizzle-orm";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
  comments,
  contributors,
  devices,
  grants,
  instances,
  placements,
  reviews,
  threads,
  tokens,
} from "../../db/schema.ts";
import { publishReview, takeAs } from "../mailbox/lifecycle-support.ts";
import { error } from "../mailbox/test-support.ts";
import { contributionSlots, publishSlots } from "../publish/lifecycle.ts";
import { executeWork } from "../publish/work.ts";
import { importFixture, required } from "./import-test-support.ts";

let f: Awaited<ReturnType<typeof importFixture>>;
beforeEach(async () => {
  f = await importFixture();
  onTestFinished(() => f.cleanup());
});

const grantPath = (id: string = f.reviewId) => `/reviews/${id}/grants`;
const postPath = (id: string = f.reviewId) => `/reviews/${id}/contributions`;
const clearPath = (id: string = f.reviewId) => `/reviews/${id}/contributors/clear`;
const scopes = { scopes: ["comment"] };
const label = "Garden team";
const summary = "Check the **roots**.";
const batch = (code: string) => ({ code, revision: 1, label, comments: [], summary });
const post = (body: unknown, id: string = f.reviewId) => f.importRequest(postPath(id), body);

async function issue(id: string = f.reviewId, who: "reviewer" | "foreign" = "reviewer") {
  const response = await f.request(grantPath(id), "POST", scopes, who);
  expect(response.status).toBe(201);
  return GrantIssued.parse(await response.json());
}
async function list(id: string = f.reviewId) {
  const response = await f.request(grantPath(id), "GET");
  expect(response.status).toBe(200);
  return GrantList.parse(await response.json()).grants;
}
async function contribute(body: unknown, id: string = f.reviewId) {
  const response = await post(body, id);
  expect(response.status).toBe(200);
  return ContributionResult.parse(await response.json());
}
async function view(id: string, revision = 1) {
  const response = await f.request(`/reviews/${id}/revisions/${revision}`, "GET");
  expect(response.status).toBe(200);
  return RevisionView.parse(await response.json());
}

async function counts(reviewId: string = f.reviewId) {
  return f.db.read(async (q) => {
    const total = async (
      table: typeof threads | typeof comments | typeof contributors | typeof placements | typeof grants,
    ) =>
      (
        await q
          .select({ n: count() })
          .from(table)
          .where(and(eq(table.ownerId, f.ownerId), eq(table.reviewId, reviewId)))
          .get()
      )?.n;
    return {
      threads: await total(threads),
      comments: await total(comments),
      contributors: await total(contributors),
      placements: await total(placements),
      grants: await total(grants),
    };
  });
}

const file = { kind: "file", path: "care.txt" };
const lines = {
  kind: "lines",
  path: file.path,
  side: "new",
  start: 2,
  end: 2,
  lines: ["wet"],
  before: ["seed"],
  after: ["leaf"],
};
const source = {
  kind: "source-lines",
  path: "weather.txt",
  start: 1,
  end: 2,
  lines: ["sunny", "rainy"],
  before: [],
  after: ["windy"],
};
const html = { kind: "html-span", path: "page.html", quote: "water" };
const topic = { kind: "topic", slug: "soil" };
const part = { ...topic, part: "summary", quote: "moisture" };
const notes = (targets: unknown[]) => targets.map((target, i) => ({ target, body: `Garden note ${i}.` }));

async function garden(
  next = "seed\nwet\nleaf\n",
  topicText = { title: "Soil moisture", summary: "Check moisture often." },
) {
  const blob = (text: string) => f.deps.blobs.put(f.ownerId, Buffer.from(text), "text/plain");
  const doc = { role: "doc", oldPath: null, oldBlob: null, flag: null };
  const response = await f.request(
    "/publish",
    "POST",
    {
      reviewKey: "c".repeat(64),
      repo: null,
      base: null,
      branch: null,
      head: null,
      title: "Garden",
      topics: [{ slug: topic.slug, ...topicText, importance: 10 }],
      writeup: {
        overview: "Plant **seeds** in soil. Soil needs soil.",
        tldr: "",
        decisions: null,
        topics: {},
        needsYou: [{ kind: "decide", text: "Choose the planting day." }],
      },
      files: [
        { ...doc, path: "notes.md", newBlob: await blob("Keep the *bed* cool...") },
        { ...doc, path: html.path, assets: [], newBlob: await blob("<p>Use <em>water</em> daily.</p>") },
        { ...doc, path: source.path, view: "source", newBlob: await blob("sunny\r\nrainy\r\nwindy\r\n") },
        {
          role: "diff",
          path: file.path,
          oldPath: null,
          flag: null,
          topic: topic.slug,
          status: "modified",
          oldBlob: await blob("seed\ndry\nleaf\n"),
          newBlob: await blob(next),
        },
      ],
    },
    "agent",
  );
  expect(response.status).toBe(200);
  return PublishResponse.parse(await response.json());
}
async function passages(id: string) {
  const revision = await view(id);
  const doc = required(revision.docs.find((d) => d.path === "notes.md"));
  const block = required(revision.writeup.sections.flatMap((s) => s.blocks).find((b) => b.text.includes("seeds")));
  return {
    writeup: { kind: "writeup-span", blockId: block.id, quote: "seeds" },
    markdown: {
      kind: "doc-span",
      path: doc.path,
      blockId: required("blocks" in doc ? doc.blocks[0] : undefined).id,
      quote: "bed",
    },
  };
}

test("a paired machine from another instance starts threads on every allowed target and all readers show its identity", async () => {
  expect(Capabilities.parse(await (await f.request("/capabilities", "GET")).json()).features).toContain(
    SECOND_OPINION_FEATURE,
  );
  const { reviewId } = await garden();
  const { code, grant } = await issue(reviewId);
  const { writeup, markdown } = await passages(reviewId);
  const targets = [writeup, markdown, html, lines, source, file, topic, part];
  const events: ReviewEvent[] = [];
  const unsubscribe = f.deps.events?.subscribe(f.ownerId, reviewId, (event) => events.push(event));
  // Exercise the real placement worker, including transfer of every kind of anchor.
  delete f.deps.publishExecutor;
  const result = await contribute({ ...batch(code), comments: notes(targets) }, reviewId);
  f.deps.publishExecutor = executeWork;
  unsubscribe?.();
  const machine = required(
    DeviceList.parse(await (await f.request("/devices", "GET")).json()).items.find((d) => d.kind === "machine"),
  );
  const contributor = { name: machine.name, label };
  expect(result).toMatchObject({ reviewId, revision: 1, contributor, refused: [] });
  expect(result.posted.map((entry) => entry.at)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, "summary"]);
  expect(events).toEqual(
    result.posted.map(({ threadId, commentId }) => ({ type: "thread", reviewId, revision: 1, threadId, commentId })),
  );
  expect(await list(reviewId)).toEqual([{ ...grant, contributors: 1 }]);
  expect(await inboxItem(reviewId)).toMatchObject({ needsYouCount: 1, unsentCount: 0 });
  expect(await counts(reviewId)).toEqual({ threads: 9, comments: 9, contributors: 1, placements: 9, grants: 1 });
  const revision = await view(reviewId);
  const completed = [
    { ...writeup, prefix: "Plant ", suffix: " in soil. Soil needs soil." },
    { ...markdown, prefix: "Keep the ", suffix: " cool..." },
    { ...html, prefix: "Use ", suffix: " daily." },
    lines,
    source,
    file,
    topic,
    { ...part, prefix: "Check ", suffix: " often." },
    { kind: "review" },
  ];
  for (const { threadId, commentId, at } of result.posted) {
    const thread = required(revision.threads.find((t) => t.id === threadId));
    expect(thread.target).toEqual(at === "summary" ? completed.at(-1) : completed[at]);
    expect(thread).toMatchObject({
      state: "open",
      createdOn: 1,
      placement: { status: "placed" },
      comments: [
        {
          id: commentId,
          author: "contributor",
          contributor,
          sent: false,
          sentOn: null,
          body: at === "summary" ? summary : `Garden note ${at}.`,
        },
      ],
    });
    expect(thread.comments[0]).not.toHaveProperty("outcome");
    expect(thread.comments[0]).not.toHaveProperty("answer");
  }
  const lead = "Comment by contributor `Synthetic laptop` (`Garden team`):";
  const item = ItemRead.parse(await (await f.importRequest(`/reviews/${reviewId}/read-item`, {})).json());
  expect(item.markdown.split(lead)).toHaveLength(10);
  expect(item.markdown).not.toContain("unsent");
  const link = { search: { tab: "comments", from: 1 }, hash: `#thread-${required(result.posted.at(-1)).threadId}` };
  const spot = LinkRead.parse(await (await f.importRequest(`/reviews/${reviewId}/read`, link)).json());
  expect(spot.markdown).toContain(`${lead}\n\n> ${summary}`);
  const download = await f.request(`/reviews/${reviewId}/revisions/1/download?comments=1`, "GET");
  expect(download.status).toBe(200);
  const page = await download.text();
  expect(page.match(/data-author="contributor"/g)).toHaveLength(9);
  expect(page).toContain("<strong>Second opinion</strong> · Synthetic laptop (Garden team)");
  expect(page).toContain("<strong>roots</strong>");
});

test("the local agent posts under the self instance's name without a paired device", async () => {
  const { reviewId } = await garden();
  const { code } = await issue(reviewId);
  const response = await f.request(postPath(reviewId), "POST", { ...batch(code), comments: notes([file]) }, "agent");
  expect(response.status).toBe(200);
  const contributor = { name: "Synthetic instance", label };
  expect(ContributionResult.parse(await response.json())).toMatchObject({
    contributor,
    posted: [{ at: 0 }, { at: "summary" }],
    refused: [],
  });
  const { threads } = await view(reviewId);
  expect(threads.map((thread) => thread.comments[0]?.contributor)).toEqual([contributor, contributor]);
});

test.each(["x".repeat(LIMITS.contributorNameChars + 1), "Garden\u202edesk"])(
  "an invalid self name falls back to This server in the result and stored thread (%#)",
  async (name) => {
    const { reviewId } = await garden();
    const { code } = await issue(reviewId);
    await f.db.query((q) =>
      q
        .update(instances)
        .set({ name })
        .where(
          and(
            eq(instances.id, f.instanceId),
            inArray(
              instances.id,
              q.select({ id: tokens.instanceId }).from(tokens).where(eq(tokens.ownerId, f.ownerId)),
            ),
          ),
        ),
    );
    const response = await f.request(postPath(reviewId), "POST", batch(code), "agent");
    expect(response.status).toBe(200);
    const contributor = { name: "This server", label };
    expect(ContributionResult.parse(await response.json()).contributor).toEqual(contributor);
    expect((await view(reviewId)).threads[0]?.comments[0]?.contributor).toEqual(contributor);
  },
);

test("a revoked machine device cannot contribute even with an unrevoked token", async () => {
  const { code } = await issue();
  const before = await counts();
  await f.db.query((q) =>
    q
      .update(devices)
      .set({ revokedAt: f.deps.now() })
      .where(and(eq(devices.ownerId, f.ownerId), eq(devices.instanceId, f.origin), eq(devices.kind, "machine"))),
  );
  await error(await post(batch(code)), 401, "unauthorized");
  expect(await counts()).toEqual(before);
});

test.each(["revokedAt", "expiresAt"] as const)("the local agent's %s is rechecked after placement", async (field) => {
  const { code } = await issue();
  const before = await counts();
  f.deps.publishExecutor = async (work) => {
    await f.db.query((q) =>
      q
        .update(tokens)
        .set({ [field]: f.deps.now() })
        .where(and(eq(tokens.ownerId, f.ownerId), eq(tokens.instanceId, f.instanceId), eq(tokens.kind, "agent"))),
    );
    return executeWork(work);
  };
  await error(await f.request(postPath(), "POST", batch(code), "agent"), 401, "unauthorized");
  expect(await counts()).toEqual(before);
});

test("hostile contributor labels stay inline data and comment Markdown goes through the sanitizer", async () => {
  const { reviewId } = await publishReview(f);
  const { code } = await issue(reviewId);
  const label = "plot` <img src=x onerror=alert(1)>";
  const summary =
    '**OK** [bad](javascript:alert) <script>bad()</script> <svg onload=alert(1)></svg>\n\n```mermaid\nclick A "javascript:alert"\n```';
  await contribute({ ...batch(code), label, summary }, reviewId);
  const item = ItemRead.parse(await (await f.importRequest(`/reviews/${reviewId}/read-item`, {})).json());
  expect(item.markdown).toContain(`Comment by contributor \`Synthetic laptop\` (\`\`${label}\`\`):`);
  const rendered = (await view(reviewId)).threads[0]?.comments[0]?.html;
  const page = await (await f.request(`/reviews/${reviewId}/revisions/1/download?comments=1`, "GET")).text();
  expect(page).toContain("plot` ");
  for (const output of [page, rendered]) {
    expect(output).toContain("<strong>OK</strong>");
    expect(output).not.toMatch(/<script|<svg|<img[^>]*onerror|href="javascript:/i);
  }
});

test("only the issuing response contains the code, and list counts distinct sessions on active grants", async () => {
  const { grant, code } = await issue();
  const now = f.deps.now();
  expect(grant).toMatchObject({
    ...scopes,
    contributors: 0,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + LIMITS.grantMs).toISOString(),
  });
  const row = required(
    await f.db.read((q) =>
      q
        .select({ grant: grants, kind: tokens.kind })
        .from(grants)
        .innerJoin(tokens, and(eq(tokens.ownerId, f.ownerId), eq(tokens.id, grants.createdBy)))
        .where(and(eq(grants.ownerId, f.ownerId), eq(grants.id, grant.id)))
        .get(),
    ),
  );
  expect(row.kind).toBe("reviewer");
  expect(row.grant.codeHash).toBe(createHash("sha256").update(code).digest("hex"));
  expect(JSON.stringify(row).includes(code)).toBe(false);
  await contribute(batch(code));
  await contribute(batch(code));
  await contribute({ ...batch(code), label: "Other session" });
  expect(await list()).toEqual([{ ...grant, contributors: 2 }]);
  const second = await issue();
  await contribute(batch(second.code));
  expect(await list()).toContainEqual({ ...second.grant, contributors: 1 });
  expect((await f.request(grantPath(), "DELETE")).status).toBe(204);
  expect(await list()).toEqual([]);
  expect(await counts()).toMatchObject({ grants: 2, contributors: 3, comments: 4 });
});

async function foreignItem() {
  const id = randomUUID();
  await f.db.query((q) =>
    q.insert(reviews).values({
      id,
      ownerId: f.otherOwnerId,
      originInstanceId: f.instanceId,
      reviewKey: "e".repeat(64),
      title: "Other garden",
    }),
  );
  return id;
}
async function invalidCode(response: Response) {
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({
    error: {
      code: "not_found",
      message: "The code is unknown, expired, revoked or for another item.",
    },
  });
}

test("invalid codes give one refusal across owners, items, scopes, expiry and revocation without writing", async () => {
  const expired = await issue();
  f.advance(LIMITS.grantMs);
  expect(await list()).toEqual([]);
  const revoked = await issue();
  expect((await f.request(grantPath(), "DELETE")).status).toBe(204);
  const wrongItem = await issue((await publishReview(f)).reviewId);
  const foreign = await issue(await foreignItem(), "foreign");
  const noScope = await issue();
  await f.db.query((q) =>
    q
      .update(grants)
      .set({ scopes: [] })
      .where(and(eq(grants.ownerId, f.ownerId), eq(grants.id, noScope.grant.id))),
  );
  const live = await issue();
  const before = await counts();
  await error(await post({ ...batch(live.code), code: undefined }), 400, "invalid_request");
  await error(await post({ ...batch(live.code), revision: 99 }), 400, "invalid_target");
  for (const { code } of [expired, revoked, wrongItem, foreign, noScope, { code: `op_${"A".repeat(43)}` }]) {
    await invalidCode(await post(batch(code)));
    expect(await counts()).toEqual(before);
  }
  await invalidCode(await post({ ...batch(revoked.code), revision: 99 }));
  expect(await counts()).toEqual(before);
});

test("inexact and missing anchors refuse only those comments, including overlapping quotes and wrong context", async () => {
  const { reviewId } = await garden();
  const { code } = await issue(reviewId);
  const { writeup, markdown } = await passages(reviewId);
  const cases = [
    [{ ...writeup, quote: "missing" }, "quote-missing"],
    [{ ...writeup, quote: "soil" }, "quote-repeated"],
    [{ ...markdown, quote: ".." }, "quote-repeated"],
    [{ ...markdown, quote: "bad" }, "quote-missing"],
    [{ ...markdown, quote: "*bed*" }, "quote-missing"],
    [{ ...html, quote: "wAter" }, "quote-missing"],
    [{ ...html, quote: "**water**" }, "quote-missing"],
    [{ ...part, part: "title", quote: "often" }, "quote-missing"],
    [{ ...lines, lines: ["dry"] }, "lines-mismatch"],
    [{ ...lines, before: ["leaf"] }, "lines-mismatch"],
    [{ ...lines, after: ["seed"] }, "lines-mismatch"],
    [{ ...source, after: ["rainy"] }, "lines-mismatch"],
    [{ ...source, before: ["extra"] }, "lines-mismatch"],
    [{ ...file, path: "absent.txt" }, "target-missing"],
    [{ ...file, path: "notes.md" }, "target-missing"],
    [{ ...topic, slug: "absent" }, "target-missing"],
    [{ ...writeup, blockId: "overview-00000000" }, "target-missing"],
    [{ ...html, path: "notes.md" }, "target-missing"],
    [{ ...source, path: file.path }, "target-missing"],
    [{ ...lines, path: source.path }, "target-missing"],
  ] as const;
  const rejected = cases.map(([target]) => target);
  const expected = cases.map(([, reason]) => reason);
  const before = await counts(reviewId);
  const failed = await contribute({ code, revision: 1, label, comments: notes(rejected) }, reviewId);
  expect(failed.posted).toEqual([]);
  expect(failed.refused.map(({ at, reason }) => [at, reason])).toEqual(expected.map((reason, i) => [i, reason]));
  for (const refusal of failed.refused) expect(refusal.message).toMatch(/^[^\n\r]+$/);
  expect(await counts(reviewId)).toEqual(before);
  const mixed = await contribute(
    { ...batch(code), comments: notes([file, ...rejected, { ...lines, side: "old", lines: ["dry"] }]) },
    reviewId,
  );
  expect(mixed.refused.map(({ reason }) => reason)).toEqual(expected);
  expect(mixed.posted.map(({ at }) => at)).toEqual([0, rejected.length + 1, "summary"]);
  expect(await counts(reviewId)).toMatchObject({ threads: 3, comments: 3, contributors: 1, placements: 3 });
});

test("diff and source lines accept empty or partial adjacent context and store the full context", async () => {
  const { reviewId } = await garden("pot\nsoil\nroot\nseed\nwet\nleaf\nbud\nflower\nfruit\n");
  const { code } = await issue(reviewId);
  const diff = { ...lines, start: 5, end: 5, before: [], after: [] };
  const targets = [
    diff,
    { ...diff, before: ["root", "seed"], after: ["leaf"] },
    { ...source, after: [] },
    { ...diff, before: ["soil", "root"] },
    { ...diff, after: ["bud"] },
  ];
  const result = await contribute({ code, revision: 1, label, comments: notes(targets) }, reviewId);
  expect(result.refused).toMatchObject([
    { at: 3, reason: "lines-mismatch" },
    { at: 4, reason: "lines-mismatch" },
  ]);
  expect(result.posted.map(({ at }) => at)).toEqual([0, 1, 2]);
  const { threads } = await view(reviewId);
  const completed = { ...diff, before: ["soil", "root", "seed"], after: ["leaf", "bud", "flower"] };
  expect(result.posted.map(({ threadId }) => threads.find((t) => t.id === threadId)?.target)).toEqual([
    completed,
    completed,
    source,
  ]);
});

test("derived line context stops at an oversized neighbor without skipping or truncating it", async () => {
  const { reviewId } = await garden(`soil\n${"x".repeat(LIMITS.contextLineChars + 1)}\nwet\nleaf\n`);
  const { code } = await issue(reviewId);
  const target = { ...lines, start: 3, end: 3, before: [], after: [] };
  const result = await contribute({ code, revision: 1, label, comments: notes([target]) }, reviewId);
  expect(result.refused).toEqual([]);
  expect((await view(reviewId)).threads[0]?.target).toEqual({ ...target, after: ["leaf"] });
});

test("anchors normalize the block and quote before matching and deriving bounded UTF-16 context", async () => {
  const overview = `${"a".repeat(45)}   clean **soil**   ${"b".repeat(45)}`;
  const { reviewId } = await publishReview(f, { writeup: { overview, tldr: "", decisions: null, topics: {} } });
  const first = required((await view(reviewId)).writeup.sections[0]?.blocks[0]);
  const target = { kind: "writeup-span", blockId: first.id, quote: "clean soil" };
  const { code } = await issue(reviewId);
  const targets = ["clean soil", "clean  soil", " clean\nsoil ", " \n "].map((quote) => ({ ...target, quote }));
  const result = await contribute({ code, revision: 1, label, comments: notes(targets) }, reviewId);
  expect(result.refused).toMatchObject([{ at: 3, reason: "quote-missing" }]);
  expect(result.posted.map(({ at }) => at)).toEqual([0, 1, 2]);
  for (const thread of (await view(reviewId)).threads)
    expect(thread.target).toEqual({
      ...target,
      prefix: `${"a".repeat(31)} `,
      suffix: ` ${"b".repeat(31)}`,
    });
});

test("second opinions match plain words and keep markers that occur literally in code", async () => {
  const overview = "Plant **seeds** with `tools` from [the shed](https://example.com). user_id. Soil Soil. `**raw**`";
  const { reviewId } = await publishReview(f, { writeup: { overview, tldr: "", decisions: null, topics: {} } });
  const { code } = await issue(reviewId);
  const blockId = required((await view(reviewId)).writeup.sections[0]?.blocks[0]).id;
  const missing = ["**seeds**", "`tools`", "[the shed](https://example.com)", "user\\_id", "**Soil**"];
  const quotes = [...missing, "Soil", "seeds", "tools", "the shed", "user_id", "**raw**"];
  const targets = quotes.map((quote) => ({ kind: "writeup-span", blockId, quote }));
  const result = await contribute({ code, revision: 1, label, comments: notes(targets) }, reviewId);
  expect(result.refused).toMatchObject([
    ...missing.map((_, at) => ({ at, reason: "quote-missing" })),
    { at: missing.length, reason: "quote-repeated" },
  ]);
  expect(result.posted.map(({ at }) => at)).toEqual([6, 7, 8, 9, 10]);
  const { threads } = await view(reviewId);
  expect(result.posted.map(({ threadId }) => threads.find((t) => t.id === threadId)?.target)).toMatchObject([
    { quote: "seeds", prefix: "Plant " },
    { quote: "tools", prefix: "Plant seeds with " },
    { quote: "the shed", prefix: "Plant seeds with tools from " },
    { quote: "user_id" },
    { quote: "**raw**" },
  ]);
});

test("topic quotes keep summary backticks and omit the read's escapes in titles", async () => {
  const text = { title: "Parse soil_data", summary: "Adds `parseSoil` to the parser." };
  const { reviewId } = await garden(undefined, text);
  const item = ItemRead.parse(await (await f.importRequest(`/reviews/${reviewId}/read-item`, {})).json());
  expect(item.markdown).toContain("### Parse soil\\_data");
  expect(item.markdown).toContain(`> ${text.summary}`);

  const { code } = await issue(reviewId);
  const title = { ...topic, part: "title", quote: text.title };
  const summary = { ...topic, part: "summary", quote: text.summary };
  const targets = [title, summary, { ...summary, quote: "Adds parseSoil to the parser." }];
  const result = await contribute({ code, revision: 1, label, comments: notes(targets) }, reviewId);
  expect(result.refused).toMatchObject([{ at: 2, reason: "quote-missing" }]);
  expect(result.posted.map(({ at }) => at)).toEqual([0, 1]);
  const { threads } = await view(reviewId);
  expect(result.posted.map(({ threadId }) => threads.find((t) => t.id === threadId))).toMatchObject([
    { target: title, placement: { status: "placed" } },
    { target: summary, placement: { status: "placed" } },
  ]);
});

test("second opinions place literal asterisks in fenced code", async () => {
  const overview = "```text\n**seeds**\n```";
  const { reviewId } = await publishReview(f, { writeup: { overview, tldr: "", decisions: null, topics: {} } });
  const block = required((await view(reviewId)).writeup.sections[0]?.blocks[0]);
  expect(block.kind).toBe("code");
  const { code } = await issue(reviewId);
  const target = { kind: "writeup-span", blockId: block.id, quote: "**seeds**" };
  const result = await contribute({ code, revision: 1, label, comments: notes([target]) }, reviewId);
  expect(result.refused).toEqual([]);
  expect((await view(reviewId)).threads).toMatchObject([{ target, placement: { status: "placed" } }]);
});

test("a failed first placement refuses one target even after its quote or range checked out", async () => {
  const { reviewId } = await garden();
  const { code } = await issue(reviewId);
  f.deps.publishExecutor = async (work) => {
    const result = await executeWork(work);
    if (result.kind === "place") {
      const first = required(result.placements[0]);
      if (first.placement.status === "placed") {
        const { location } = first.placement;
        if (location.kind === "lines")
          first.placement = { status: "placed", location: { ...location, start: 1, end: 1 } };
        else if (location.kind !== "review") first.placement = { status: "unplaced", reason: "block-gone" };
      }
    }
    return result;
  };
  const result = await contribute({ ...batch(code), comments: notes([html, part, lines, file]) }, reviewId);
  expect(result.refused.map(({ reason }) => reason)).toEqual([
    "quote-missing",
    "quote-missing",
    "lines-mismatch",
    "target-missing",
  ]);
  expect(result.posted).toMatchObject([{ at: "summary" }]);
});

test("scope, size and strict request validation run before contribution work", async () => {
  const { code } = await issue();
  const input = batch(code);
  for (const method of ["GET", "POST", "DELETE"])
    await error(
      await f.request(grantPath(), method, method === "POST" ? scopes : undefined, "agent"),
      403,
      "forbidden",
    );
  await error(await f.request(postPath(), "POST", input), 403, "forbidden");
  await error(await f.request(postPath(), "POST", input, "otherAgent"), 404, "not_found");
  await error(await f.request(grantPath(), "POST", { ...scopes, extra: true }), 400, "invalid_request");
  await error(await f.request(grantPath(), "POST", "x".repeat(LIMITS.requestJsonBytes)), 413, "too_large");
  await error(await post("x".repeat(LIMITS.requestJsonBytes)), 413, "too_large");
  for (const body of [
    { ...input, label: `Team ${code} A` },
    { ...input, threadId: randomUUID() },
    { ...input, comments: [{ target: file, body: "Check\u{e0061} roots." }] },
    { ...input, comments: [{ target: file, body: "note", threadId: randomUUID() }] },
    { ...input, comments: notes([{ ...html, prefix: "Use " }]) },
    { ...input, comments: notes([{ kind: "review" }]) },
    { ...input, comments: notes([{ kind: "question", questionId: "plan", path: "ask.json" }]) },
    { ...input, comments: notes([{ kind: "pdf-page", path: "page.pdf", page: 1 }]) },
  ])
    await error(await post(body), 400, "invalid_request");
  expect(await counts()).toEqual({ contributors: 0, threads: 0, comments: 0, placements: 0, grants: 1 });
});

test("each endpoint checks ownership and rejects moved items before checking the code", async () => {
  const code = `op_${"B".repeat(43)}`;
  async function refused(id: string, status: number, reason: string) {
    for (const method of ["GET", "POST", "DELETE"])
      await error(await f.request(grantPath(id), method, method === "POST" ? scopes : undefined), status, reason);
    await error(await post(batch(code), id), status, reason);
    await error(await f.request(clearPath(id), "POST", { name: "Synthetic laptop", label }), status, reason);
  }
  await refused(await foreignItem(), 404, "unknown_review");
  await refused(randomUUID(), 404, "unknown_review");
  const { reviewId } = await publishReview(f);
  await f.db.query((q) =>
    q
      .update(reviews)
      .set({ movedToUrl: "https://example.com/r/moved" })
      .where(and(eq(reviews.ownerId, f.ownerId), eq(reviews.id, reviewId))),
  );
  await refused(reviewId, 409, "review_moved");
});

test("a binned item allows listing and revoking codes, and restore keeps them revoked", async () => {
  const { grant, code } = await issue();
  expect((await f.request(`/reviews/${f.reviewId}/bin`)).status).toBe(204);
  await error(await f.request(grantPath(), "POST", scopes), 409, "review_in_bin");
  await error(await post(batch(code)), 409, "review_in_bin");
  await error(await f.request(clearPath(), "POST", { name: "Synthetic laptop", label }), 409, "review_in_bin");
  expect(await list()).toEqual([grant]);
  expect((await f.request(grantPath(), "DELETE")).status).toBe(204);
  expect(await list()).toEqual([]);
  expect((await f.request(`/reviews/${f.reviewId}/restore`)).status).toBe(204);
  await invalidCode(await post(batch(code)));
});

test("clearing requires the owner's reviewer session and a strict contributor identity", async () => {
  const { contributor } = await contribute(batch((await issue()).code));
  const before = await counts();
  await error(await f.request(clearPath(), "POST", contributor, "foreign"), 404, "unknown_review");
  await error(await f.request(clearPath(), "POST", contributor, "agent"), 403, "forbidden");
  await error(await f.request(clearPath(), "POST", { ...contributor, extra: true }), 400, "invalid_request");
  await error(await f.request(clearPath(), "POST", { ...contributor, label: "Other" }), 404, "not_found");
  expect(await counts()).toEqual(before);
});

test("clearing over 100 comments sends one thread event for the whole review", async () => {
  const { reviewId } = await garden();
  const { code } = await issue(reviewId);
  const input = { ...batch(code), comments: notes(Array(25).fill(file)) };
  const { contributor } = await contribute(input, reviewId);
  for (let i = 0; i < 3; i++) await contribute(input, reviewId);
  const events: ReviewEvent[] = [];
  f.deps.events?.subscribe(f.ownerId, reviewId, (event) => events.push(event));
  const response = await f.request(clearPath(reviewId), "POST", contributor);
  expect(ClearContributorResult.parse(await response.json())).toEqual({ deleted: 104 });
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ type: "thread", reviewId, revision: 1 });
});

test("clearing across grants removes only matching comments, empty threads and all their placements", async () => {
  const { reviewId } = await garden();
  const first = await contribute({ ...batch((await issue(reviewId)).code), comments: notes([file]) }, reviewId);
  expect((await f.request(`/threads/${required(first.posted[0]).threadId}/resolve`)).status).toBe(204);
  expect((await f.request(grantPath(reviewId), "DELETE")).status).toBe(204);
  const { code } = await issue(reviewId);
  const second = await contribute(batch(code), reviewId);
  const otherLabel = await contribute({ ...batch(code), label: "Other team" }, reviewId);
  const local = await f.request(postPath(reviewId), "POST", batch(code), "agent");
  const otherName = ContributionResult.parse(await local.json());
  await contribute(batch((await issue()).code));
  await garden("root\nseed\nwet\nleaf\n");

  const events: ReviewEvent[] = [];
  f.deps.events?.subscribe(f.ownerId, reviewId, (event) => events.push(event));
  const response = await f.request(clearPath(reviewId), "POST", first.contributor);
  expect(response.status).toBe(200);
  expect(ClearContributorResult.parse(await response.json())).toEqual({ deleted: 3 });
  await error(await f.request(clearPath(reviewId), "POST", first.contributor), 404, "not_found");
  expect(events).toHaveLength(1);
  expect(
    [...first.posted, ...second.posted].map(({ threadId }) => ({ type: "thread", reviewId, revision: 2, threadId })),
  ).toContainEqual(events[0]);
  expect(await counts(reviewId)).toEqual({ threads: 2, comments: 2, contributors: 4, placements: 4, grants: 2 });
  expect((await counts()).comments).toBe(1);
  const retained = (await view(reviewId, 2)).threads;
  for (const other of [otherLabel, otherName])
    expect(retained).toContainEqual(expect.objectContaining({ id: required(other.posted[0]).threadId }));
});

test("clearing keeps the owner's and agent's replies, thread state and placement", async () => {
  const { reviewId } = await publishReview(f);
  const { contributor, posted } = await contribute(batch((await issue(reviewId)).code), reviewId);
  const { threadId } = required(posted[0]);
  const owner = await f.comment(threadId, "Please check this.");
  expect((await f.request(`/reviews/${reviewId}/sends`, "POST", { revision: 1, kind: "go" })).status).toBe(201);
  const reply = { body: "Checked.", outcome: "explained" };
  expect((await f.request(`/comments/${owner.commentId}/reply`, "POST", reply, "agent")).status).toBe(201);
  const before = required((await view(reviewId)).threads[0]);
  expect((await f.request(clearPath(reviewId), "POST", contributor)).status).toBe(200);
  expect((await view(reviewId)).threads).toEqual([{ ...before, comments: before.comments.slice(1) }]);
});

async function inboxItem(id: string = f.reviewId) {
  const response = await f.request("/items/query", "POST", {
    definition: { version: 1, sort: "updated", limit: null },
  });
  return required(ItemQueryResult.parse(await response.json()).items.find((row) => row.id === id));
}

test("openThreads skips contributor-only threads and counts a mixed thread once", async () => {
  const input = batch((await issue()).code);
  const { threadId } = required((await contribute(input)).posted[0]);
  await contribute(input);
  expect((await inboxItem()).openThreads).toBe(0);
  await f.comment(threadId, "Please check this.");
  await f.comment(threadId, "Check the leaves too.");
  expect(await inboxItem()).toMatchObject({ openThreads: 1, unsentCount: 2 });
  expect((await f.request(`/threads/${threadId}/resolve`)).status).toBe(204);
  expect((await inboxItem()).openThreads).toBe(0);
});

test("only reviewer feedback counts as a draft or goes to take, even in a contributor's thread", async () => {
  const { code } = await issue();
  const before = await inboxItem();
  const { threadId } = required((await contribute(batch(code))).posted[0]);
  expect(await inboxItem()).toMatchObject({ unsentCount: 0, needsYouCount: before.needsYouCount, state: "open" });
  expect(await f.take()).toMatchObject({ kind: "pending" });
  const sends = `/reviews/${f.reviewId}/sends`;
  await error(await f.request(sends, "POST", { kind: "go", revision: 1 }), 400, "empty_send");
  const owner = await f.comment(threadId, "Please check this.");
  expect((await inboxItem()).unsentCount).toBe(1);
  await error(await f.request(sends, "POST", { kind: "approve", revision: 1 }), 409, "unsent_comments");
  await f.send();
  expect((await inboxItem()).unsentCount).toBe(0);
  const delivery = await f.take();
  expect(delivery).toMatchObject({
    kind: "go",
    comments: [{ id: owner.commentId, body: "Please check this.", history: [] }],
  });
  expect(JSON.stringify(delivery)).not.toContain(summary);
  expect(JSON.stringify(delivery)).not.toContain(label);
});

async function takeGo(reviewId: string, accepts = ["closed", "contributor"]) {
  const response = await takeAs(f, reviewId, accepts);
  expect(response.status).toBe(200);
  const raw = await response.json();
  const result = WaitResult.parse(raw);
  expect(result).toEqual(raw);
  if (result.kind !== "go") throw new Error("not go");
  return result;
}

test("a take accepting contributor skips a second opinion dismissed after Send", async () => {
  const { posted } = await contribute(batch((await issue()).code));
  await f.send({ kind: "go", revision: 1, instruction: "Check drainage." });
  expect((await f.request(`/threads/${required(posted[0]).threadId}/resolve`)).status).toBe(204);
  const result = await takeGo(f.reviewId, ["contributor"]);
  expect(result.comments).toEqual([]);
  expect(result).not.toHaveProperty("contributorContext");
  expect(result).not.toHaveProperty("contributorContextTrimmed");
});

test.each([true, false])(
  "a Go separates replied, resolved and untouched second opinions (opt-in %s)",
  async (optIn) => {
    const { reviewId } = await garden();
    const { code } = await issue(reviewId);
    const { posted, contributor } = await contribute(
      { code, revision: 1, label, comments: notes([file, topic, lines]) },
      reviewId,
    );
    const first = required(posted[0]);
    const second = required(posted[1]);
    const third = required(posted[2]);
    const owner = await f.comment(first.threadId, "Please check this.");
    expect((await f.request(`/threads/${second.threadId}/resolve`)).status).toBe(204);
    expect((await f.request(`/reviews/${reviewId}/sends`, "POST", { kind: "go", revision: 1 })).status).toBe(201);
    await garden("root\nseed\nwet\nleaf\n");
    const result = await takeGo(reviewId, optIn ? ["closed", "contributor"] : ["closed"]);
    expect(result).toMatchObject({
      revision: 2,
      sentOn: 1,
      comments: [{ id: owner.commentId, threadId: first.threadId, body: "Please check this." }],
    });
    expect(result.comments).toHaveLength(1);
    expect(result).not.toHaveProperty("contributorContextTrimmed");
    expect(JSON.stringify(result)).not.toContain("Garden note 1.");
    if (!optIn) {
      expect(result.comments[0]?.history).toEqual([]);
      expect(result).not.toHaveProperty("contributorContext");
      expect(JSON.stringify(result)).not.toContain("Garden note");
      return;
    }
    expect(result.comments[0]?.history).toEqual([{ author: "contributor", body: "Garden note 0.", contributor }]);
    expect(result.contributorContext).toEqual([
      {
        id: third.commentId,
        threadId: third.threadId,
        target: lines,
        placement: { status: "placed", location: { kind: "lines", path: file.path, side: "new", start: 3, end: 3 } },
        body: "Garden note 2.",
        contributor,
      },
    ]);
  },
);

test("an instruction-only delivery includes notes posted after Send and skips resolved threads and drafts at take", async () => {
  const { code } = await issue();
  const note = async (summary: string) => required((await contribute({ ...batch(code), summary })).posted[0]);
  const dismissed = await note("Dismissed");
  const draft = await note("Draft reply");
  expect((await f.request(`/threads/${dismissed.threadId}/resolve`)).status).toBe(204);
  await f.send({ kind: "go", revision: 1, instruction: "First" });
  f.advance(1);
  await note("At the second Send");
  await f.send({ kind: "go", revision: 1, instruction: "Second" });
  f.advance(1);
  await note("After the second Send");
  await f.comment(draft.threadId, "Not sent yet");

  const result = await takeGo(f.reviewId);
  expect(result.instructions).toEqual(["First", "Second"]);
  expect(result.comments).toEqual([]);
  expect(result.contributorContext?.map((entry) => entry.body)).toEqual([
    "At the second Send",
    "After the second Send",
  ]);
  expect((await f.request(`/deliveries/${result.deliveryId}/confirm`, "POST", undefined, "agent")).status).toBe(204);
  expect((await f.request(`/threads/${dismissed.threadId}/reopen`)).status).toBe(204);
  await f.send();
  const next = await takeGo(f.reviewId);
  expect(next.comments[0]?.history).toMatchObject([{ author: "contributor", body: "Draft reply" }]);
  expect(next.contributorContext?.map((entry) => entry.body)).toEqual([
    "Dismissed",
    "At the second Send",
    "After the second Send",
  ]);
});

test("an imported PDF page contribution is eligible only when the take accepts pdf-page", async () => {
  const scope = { ownerId: f.ownerId, reviewId: f.reviewId };
  const contributorId = randomUUID();
  const threadId = randomUUID();
  const id = randomUUID();
  const contributor = { name: "Synthetic laptop", label };
  const target = { kind: "pdf-page", path: "garden.pdf", page: 2 } as const;
  const placement = { status: "placed", location: target } as const;
  await f.db.transaction(async (q) => {
    await q.insert(contributors).values({ ...scope, id: contributorId, ...contributor });
    await q.insert(threads).values({ ...scope, id: threadId, target, createdRevisionId: f.revisionId });
    await q.insert(comments).values({ ...scope, id, threadId, author: "contributor", contributorId, body: summary });
    await q.insert(placements).values({ ...scope, threadId, revisionId: f.revisionId, ...placement });
  });
  await f.send({ kind: "go", revision: 1, instruction: "Explain" });
  const withoutPages = await takeGo(f.reviewId, ["contributor"]);
  expect(withoutPages).not.toHaveProperty("contributorContext");
  expect(withoutPages).not.toHaveProperty("contributorContextTrimmed");

  f.advance(LEASE_SECONDS * 1000 + 1);
  const withPages = await takeGo(f.reviewId, ["contributor", "pdf-page"]);
  expect(withPages.contributorContext).toEqual([{ id, threadId, target, placement, body: summary, contributor }]);
  expect(withPages).not.toHaveProperty("contributorContextTrimmed");
});

test("context stays within the review and uses the missing-placement fallback on a newer revision", async () => {
  const { reviewId } = await garden();
  await contribute(batch((await issue(reviewId)).code), reviewId);
  await f.send({ kind: "go", revision: 1, instruction: "Explain" });
  const empty = await takeGo(f.reviewId);
  expect(empty).not.toHaveProperty("contributorContext");
  expect(empty).not.toHaveProperty("contributorContextTrimmed");

  await contribute(batch((await issue()).code));
  await f.send({ kind: "go", revision: 1, instruction: "Check" });
  await f.revision(2);
  const result = await takeGo(f.reviewId);
  expect(result.contributorContext).toMatchObject([
    { body: summary, placement: { status: "unplaced", reason: "not-placed" } },
  ]);
});

const contextBytes = (entries: unknown[]) => Buffer.byteLength(`,"contributorContext":${JSON.stringify(entries)}`);

test.each([0, 1])(
  "the context cap preserves reviewer feedback and history at the limit plus %i bytes",
  async (extra) => {
    const input = batch((await issue()).code);
    const note = async (body: string) => {
      const { contributor, posted } = await contribute({ ...input, summary: body });
      const { commentId: id, threadId } = required(posted[0]);
      const target = { kind: "review" };
      return { id, threadId, target, placement: { status: "placed", location: target }, body, contributor };
    };
    const first = await note("Check drainage.");
    const owner = await f.comment(first.threadId, "Please explain.");
    const prefix = [await note("水".repeat(20000)), await note("枝".repeat(20000))];
    // UUIDs have fixed width, so the first entry gives the overhead for the next one.
    const room = LIMITS.contributorContextBytes - contextBytes([...prefix, { ...first, body: "" }]);
    const last = await note("x".repeat(room + extra));
    await note("Short final note");
    await f.send();

    const result = await takeGo(f.reviewId);
    expect(result.comments).toMatchObject([{ id: owner.commentId, body: "Please explain." }]);
    expect(result.comments[0]?.history).toEqual([
      { author: "contributor", body: first.body, contributor: first.contributor },
    ]);
    expect(result.contributorContext).toEqual(extra ? prefix : [...prefix, last]);
    expect(contextBytes(required(result.contributorContext))).toBeLessThanOrEqual(LIMITS.contributorContextBytes);
    expect(result.contributorContextTrimmed).toBe(true);
  },
);

test("context uses only the bytes left after shared history, including commas and the trim flag", async () => {
  const { code } = await issue();
  const input = { ...batch(code), label: 'Garden "水"' };
  const history = '枝"\n'.repeat(5000);
  const { posted, contributor } = await contribute({ ...input, summary: history });
  const { threadId } = required(posted[0]);
  await f.comment(threadId, "First reply");
  await f.comment(threadId, "Second reply");
  const bodies = ['"水"\n'.repeat(500), "Second note", "枝".repeat(10000), "Short last note"];
  for (const summary of bodies) await contribute({ ...input, summary });
  await f.send();
  const full = await takeGo(f.reviewId);
  expect(full).not.toHaveProperty("contributorContextTrimmed");
  expect(full.comments.map((comment) => comment.body)).toEqual(["First reply", "Second reply"]);
  for (const comment of full.comments)
    expect(comment.history).toEqual([{ author: "contributor", body: history, contributor }]);
  const { contributorContext, ...base } = full;
  const context = required(contributorContext);
  expect(context.map((entry) => entry.body)).toEqual(bodies);

  // Reclaim the same Send at exact byte boundaries. Only the delivery id changes.
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const none = { ...base, contributorContextTrimmed: true };
  const one = { ...none, contributorContext: context.slice(0, 1) };
  const two = { ...none, contributorContext: context.slice(0, 2) };
  for (const [maxBytes, expected] of [
    [bytes(none) - 1, base],
    [bytes(none), none],
    [bytes(two) - 1, one],
    [bytes(two), two],
    [bytes(full), full],
  ] as const) {
    f.advance(LEASE_SECONDS * 1000 + 1);
    const response = await f.request(
      `/reviews/${f.reviewId}/take`,
      "POST",
      { maxBytes, accepts: ["contributor"] },
      "agent",
    );
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(maxBytes);
    const result = WaitResult.parse(JSON.parse(text));
    if (result.kind !== "go") throw new Error("not go");
    expect(result).toEqual({ ...expected, deliveryId: result.deliveryId });
  }
});

test("an Ask stays unanswered and a pub accepts a second opinion on its document", async () => {
  const writeup = { overview: "", tldr: "", decisions: null, topics: {} };
  const set = { version: 1, questions: [{ id: "sow", type: "yes-no", prompt: "Sow now?" }] };
  const newBlob = await f.deps.blobs.put(f.ownerId, Buffer.from(JSON.stringify(set)), "application/json");
  const response = await f.request(
    "/publish",
    "POST",
    {
      reviewKey: "b".repeat(64),
      repo: null,
      branch: null,
      title: "Planting",
      head: null,
      base: null,
      writeup,
      topics: [],
      files: [{ role: "questions", path: "ask.json", newBlob, oldBlob: null, oldPath: null, flag: null }],
    },
    "agent",
  );
  const ask = PublishResponse.parse(await response.json()).reviewId;
  await contribute(batch((await issue(ask)).code), ask);
  expect(await inboxItem(ask)).toMatchObject({ kind: "ask", unsentCount: 0, openQuestions: 1 });
  expect((await view(ask)).questionSet?.questions).toMatchObject([{ id: "sow", open: true }]);
  await error(await f.request(`/reviews/${ask}/sends`, "POST", { kind: "approve", revision: 1 }), 409, "invalid_state");
  const pub = (await publishReview(f, { writeup, docs: { [html.path]: "<p>Use water.</p>" } })).reviewId;
  const result = await contribute({ ...batch((await issue(pub)).code), comments: notes([html]) }, pub);
  expect(result.refused).toEqual([]);
  expect(await inboxItem(pub)).toMatchObject({ kind: "publish", unsentCount: 0 });
});

test("a second opinion neither approves nor prevents reviewer approval", async () => {
  await contribute(batch((await issue()).code));
  expect(await f.review()).toMatchObject({ state: "open", approvedRevision: null });
  expect(await f.take()).toMatchObject({ kind: "pending" });
  await f.send({ revision: 1, kind: "approve" });
  expect(await f.review()).toMatchObject({ state: "approved", approvedRevision: f.revisionId });
  expect(await f.take()).toMatchObject({ kind: "approve", revision: 1 });
});

test("contributors cannot continue a thread, the author cannot reply, and the reviewer can manage it", async () => {
  const { reviewId } = await publishReview(f);
  const { code } = await issue(reviewId);
  const { threadId, commentId } = required((await contribute(batch(code), reviewId)).posted[0]);
  const path = `/threads/${threadId}`;
  const comment = `/comments/${commentId}`;
  const reply = { body: "Explain.", outcome: "explained" };
  await error(await f.request(`${comment}/reply`, "POST", reply, "agent"), 404, "not_found");
  await error(await f.request(comment, "PATCH", { body: "changed" }), 404, "not_found");
  await error(await f.request(comment, "DELETE"), 404, "not_found");
  await error(await f.importRequest(`${path}/comments`, { body: "more" }), 403, "forbidden");
  await error(await f.importRequest(`${comment}/reply`, reply), 404, "not_found");
  await error(await post({ ...batch(code), threadId }, reviewId), 400, "invalid_request");
  await f.comment(threadId, "Reviewer response.");
  expect((await f.request(`${path}/resolve`)).status).toBe(204);
  expect((await view(reviewId)).threads).toMatchObject([
    {
      state: "resolved",
      comments: [
        { author: "contributor", body: summary },
        { author: "user", body: "Reviewer response.", sent: false },
      ],
    },
  ]);
  expect((await f.request(`${path}/reopen`)).status).toBe(204);
  expect((await view(reviewId)).threads[0]?.state).toBe("open");
});

test("retirement keeps a second opinion and delete for good removes comments, contributors and grants", async () => {
  await contribute(batch((await issue()).code));
  expect((await f.request(grantPath(), "DELETE")).status).toBe(204);
  await issue();
  const before = await counts();
  expect(before).toEqual({ threads: 1, comments: 1, contributors: 1, placements: 1, grants: 2 });
  expect((await f.request(`/reviews/${f.reviewId}/retire`)).status).toBe(204);
  expect(await counts()).toEqual(before);
  expect((await f.request(`/reviews/${f.reviewId}/bin`)).status).toBe(204);
  expect((await f.request(`/bin/${f.reviewId}`, "DELETE")).status).toBe(204);
  await f.blobCleanup();
  expect(await f.review()).toBeUndefined();
  expect(await counts()).toEqual({ threads: 0, comments: 0, contributors: 0, placements: 0, grants: 0 });
});

async function limit(response: Response, message: string) {
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    error: { code: "invalid_state", message: expect.stringContaining(message) },
  });
}

test("active grant and contributor counts enforce their caps and allow returning sessions", async () => {
  const { code } = await issue();
  for (let i = 1; i < LIMITS.activeGrantsPerItem; i++) await issue();
  const full = await counts();
  await limit(await f.request(grantPath(), "POST", scopes), `${LIMITS.activeGrantsPerItem} active`);
  expect(await counts()).toEqual(full);
  for (let i = 0; i < LIMITS.contributorsPerGrant; i++) await contribute({ ...batch(code), label: `session ${i}` });
  const used = await counts();
  const executor = vi.fn(executeWork);
  f.deps.publishExecutor = executor;
  await limit(await post(batch(code)), `${LIMITS.contributorsPerGrant} contributors`);
  expect(executor).not.toHaveBeenCalled();
  expect(await counts()).toEqual(used);
  await contribute({ ...batch(code), label: "session 0" });
  expect((await counts()).contributors).toBe(LIMITS.contributorsPerGrant);
  expect((await f.request(grantPath(), "DELETE")).status).toBe(204);
  await issue();
  expect(await list()).toHaveLength(1);
});

test("all-refused batches use up only their own code's batch limit before the publish slot", async () => {
  const { code } = await issue();
  const other = await issue();
  const before = await counts();
  const input = { code, revision: 1, label, comments: notes([{ ...file, path: "absent.txt" }]) };
  for (let i = 0; i < LIMITS.grantBatches; i++) {
    const result = await contribute(input);
    expect(result.posted).toEqual([]);
    expect(result.refused).toMatchObject([{ at: 0, reason: "target-missing" }]);
  }
  const acquire = vi.spyOn(publishSlots, "acquire");
  onTestFinished(() => acquire.mockRestore());
  const executor = vi.fn(executeWork);
  f.deps.publishExecutor = executor;
  await limit(await post({ ...batch(code), label: "Other session" }), `${LIMITS.grantBatches} batches`);
  expect(acquire).not.toHaveBeenCalled();
  expect(executor).not.toHaveBeenCalled();
  expect(await counts()).toEqual(before);
  expect((await contribute(batch(other.code))).posted).toHaveLength(1);
});

test("the full batch must fit contributor and cross-grant item limits before placement", async () => {
  const { reviewId } = await garden();
  const { code } = await issue(reviewId);
  const input = (code: string, label: string, n: number) => ({
    ...batch(code),
    label,
    comments: notes(Array(n - 1).fill(file)),
  });
  async function fill(code: string, label: string, n: number) {
    for (let left = n; left > 0; left -= LIMITS.contributionComments) {
      const size = Math.min(left, LIMITS.contributionComments);
      expect((await contribute(input(code, label, size), reviewId)).posted).toHaveLength(size);
    }
  }
  await fill(code, label, LIMITS.contributorComments - 1);
  const acquire = vi.spyOn(publishSlots, "acquire");
  onTestFinished(() => acquire.mockRestore());
  const executor = vi.fn(executeWork);
  f.deps.publishExecutor = executor;
  const before = await counts(reviewId);
  await limit(await post(input(code, label, 2), reviewId), `${LIMITS.contributorComments} comments`);
  const partial = { ...batch(code), comments: notes([{ ...file, path: "absent.txt" }]) };
  await limit(await post(partial, reviewId), `${LIMITS.contributorComments} comments`);
  expect(await counts(reviewId)).toEqual(before);
  expect(acquire).not.toHaveBeenCalled();
  expect(executor).not.toHaveBeenCalled();
  await contribute(batch(code), reviewId);
  executor.mockClear();
  await limit(await post(batch(code), reviewId), `${LIMITS.contributorComments} comments`);
  expect(executor).not.toHaveBeenCalled();
  const other = await issue(reviewId);
  for (
    let total = LIMITS.contributorComments;
    total < LIMITS.itemContributorComments - 1;
    total += LIMITS.contributorComments
  )
    await fill(
      other.code,
      `session ${total}`,
      Math.min(LIMITS.contributorComments, LIMITS.itemContributorComments - 1 - total),
    );
  const almostFull = await counts(reviewId);
  expect(almostFull.comments).toBe(LIMITS.itemContributorComments - 1);
  acquire.mockClear();
  await limit(
    await post(input(other.code, label, 2), reviewId),
    `${LIMITS.itemContributorComments} contributor comments`,
  );
  expect(await counts(reviewId)).toEqual(almostFull);
  expect(acquire).not.toHaveBeenCalled();
  await contribute(batch(other.code), reviewId);
  expect((await counts(reviewId)).comments).toBe(LIMITS.itemContributorComments);
  // A full item can exceed the context byte cap even with short comments.
  const send = { kind: "go", revision: 1, instruction: "Explain" };
  expect((await f.request(`/reviews/${reviewId}/sends`, "POST", send)).status).toBe(201);
  const result = await takeGo(reviewId);
  const context = required(result.contributorContext);
  expect(context.length).toBeLessThan(LIMITS.itemContributorComments);
  expect(contextBytes(context)).toBeLessThanOrEqual(LIMITS.contributorContextBytes);
  expect(result.contributorContextTrimmed).toBe(true);
});

test.each(["contribution", "publish"])("the batch deadline covers the %s slot wait", async (slot) => {
  const { code } = await issue();
  const before = await counts();
  const slots = slot === "contribution" ? [contributionSlots] : [publishSlots, publishSlots];
  for (const pool of slots) onTestFinished(await pool.acquire());
  f.deps.contributionMs = 30;
  const executor = vi.fn(executeWork);
  f.deps.publishExecutor = executor;
  await error(await post(batch(code)), 413, "too_large");
  expect(executor).not.toHaveBeenCalled();
  expect(await counts()).toEqual(before);
});

test("the batch deadline stops a slow placement on a later revision without committing anything", async () => {
  const { code } = await issue();
  await f.revision(2);
  await f.revision(3);
  const before = await counts();
  f.deps.contributionMs = 100;
  let placements = 0;
  f.deps.publishExecutor = async (work) => {
    if (++placements === 2) await delay(250);
    return executeWork(work);
  };
  const response = await post(batch(code));
  expect(placements).toBe(2);
  expect(response.status).toBe(413);
  expect(await response.json()).toEqual({
    error: { code: "too_large", message: "Placing the batch timed out. Post fewer comments at a time." },
  });
  expect(await counts()).toEqual(before);
});

test("the final commit check catches elapsed time even before the deadline timer fires", async () => {
  const { code } = await issue();
  const before = await counts();
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  onTestFinished(() => clock.mockRestore());
  f.deps.publishExecutor = async (work) => {
    const result = await executeWork(work);
    clock.mockReturnValue(LIMITS.contributionMs);
    return result;
  };
  await error(await post(batch(code)), 413, "too_large");
  expect(await counts()).toEqual(before);
});

test("a client abort during placement keeps its existing invalid_request response", async () => {
  const { code } = await issue();
  const before = await counts();
  const client = new AbortController();
  f.deps.publishExecutor = (work) => {
    client.abort();
    return executeWork(work);
  };
  await error(await f.importRequest(postPath(), batch(code), client.signal), 400, "invalid_request");
  expect(await counts()).toEqual(before);
});

test("a second batch waits outside the publish slots while the owner can start a thread", async () => {
  const { code } = await issue();
  const other = await publishReview(f);
  const otherGrant = await issue(other.reviewId);
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let placements = 0;
  f.deps.publishExecutor = async (work) => {
    if (work.kind === "place" && work.contribution && ++placements === 1) {
      entered.resolve();
      await resume.promise;
    }
    return executeWork(work);
  };
  const first = post(batch(code));
  await entered.promise;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    let settled = false;
    const second = Promise.resolve(post(batch(otherGrant.code), other.reviewId)).finally(() => {
      settled = true;
    });
    await f.thread();
    expect(placements).toBe(1);
    await vi.advanceTimersByTimeAsync(29999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const response = await second;
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      error: { code: "rate_limited", message: "Another second-opinion batch is running. Try again when it finishes." },
    });
    expect(placements).toBe(1);
  } finally {
    vi.useRealTimers();
    resume.resolve();
    expect((await first).status).toBe(200);
  }
  await contribute(batch(code));
  expect(placements).toBe(2);
});

test("publishing and posting against an older revision both follow normal line placement", async () => {
  const { reviewId } = await garden();
  const { code } = await issue(reviewId);
  const body = { code, label, revision: 1, comments: notes([lines]) };
  await contribute(body, reviewId);
  const next = await garden("root\nseed\nwet\nleaf\n");
  expect(next).toMatchObject({ reviewId, revision: 2, placed: 1 });
  const events: ReviewEvent[] = [];
  f.deps.events?.subscribe(f.ownerId, reviewId, (event) => events.push(event));
  expect(await contribute(body, reviewId)).toMatchObject({ revision: 1, refused: [] });
  expect(events).toMatchObject([{ type: "thread", revision: 2 }]);
  for (const [seq, start] of [
    [1, 2],
    [2, 3],
  ] as const) {
    const current = await view(reviewId, seq);
    expect(current.threads).toHaveLength(2);
    for (const thread of current.threads)
      expect(thread).toMatchObject({
        target: lines,
        createdOn: 1,
        placement: { status: "placed", location: { kind: "lines", start, end: start } },
      });
  }
});

test.each(["revoked", "expired"])("a grant %s during placement is checked again before any write", async (failure) => {
  const { code } = await issue();
  const before = await counts();
  f.deps.publishExecutor = async (work) => {
    if (failure === "revoked") expect((await f.request(grantPath(), "DELETE")).status).toBe(204);
    else f.advance(LIMITS.grantMs);
    return executeWork(work);
  };
  await invalidCode(await post(batch(code)));
  expect(await counts()).toEqual(before);
});

test("a machine detached during placement cannot finish the batch", async () => {
  const { code } = await issue();
  const before = await counts();
  const machine = required(
    DeviceList.parse(await (await f.request("/devices", "GET")).json()).items.find((d) => d.kind === "machine"),
  );
  f.deps.publishExecutor = async (work) => {
    expect((await f.request(`/devices/${machine.id}`, "DELETE")).status).toBe(204);
    return executeWork(work);
  };
  await error(await post(batch(code)), 401, "unauthorized");
  expect(await counts()).toEqual(before);
});

test.each([1, 3])(
  "a racing publish retries the snapshot, stopping after three attempts (%i changes)",
  async (changes) => {
    const { code } = await issue();
    const before = await counts();
    let attempts = 0;
    f.deps.publishExecutor = async (work) => {
      if (work.kind === "place" && work.contribution && ++attempts <= changes) await f.revision(attempts + 1);
      return executeWork(work);
    };
    const response = await post(batch(code));
    if (changes === 3) {
      await error(response, 409, "publish_conflict");
      expect(await counts()).toEqual(before);
      expect(attempts).toBe(3);
    } else {
      expect(response.status).toBe(200);
      expect(await counts()).toMatchObject({ placements: 2, threads: 1, comments: 1, contributors: 1 });
      expect(attempts).toBe(2);
    }
  },
);
