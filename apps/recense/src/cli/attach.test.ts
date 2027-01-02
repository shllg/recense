import { createHash, randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AGENT_TAGS_FEATURE,
  Capabilities,
  CONTRIBUTOR_PICKS_FEATURE,
  ContributionResult,
  DIFF_IMAGES_FEATURE,
  FLAGGED_TEXT_SIDE_FEATURE,
  GrantIssued,
  HISTORICAL_ANSWER_CHOICES_FEATURE,
  ImportBundle,
  InboxList,
  LIMITS,
  NEEDS_YOU_FEATURE,
  NEEDS_YOU_OPTIONS,
  NEEDS_YOU_OPTIONS_FEATURE,
  NEEDS_YOU_PATH,
  PairingCreated,
  PublishResponse,
  QUESTIONS_FEATURE,
  REMOVED_MEDIA_FEATURE,
  REVIEW_BIN_FEATURE,
  RevisionView,
  SECOND_OPINION_FEATURE,
  type Target,
  ThreadCreated,
  WaitResult,
} from "@recense/contract";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, onTestFinished, test, vi } from "vitest";
import { openDb } from "../db/client.ts";
import { listBin } from "../db/repo/lifecycle.ts";
import { addItemTag, createTag, removeItemTag } from "../db/repo/tags.ts";
import {
  comments,
  contributors,
  deliveries,
  devices,
  diffImages,
  docAssets,
  instances,
  itemTags,
  owners,
  reviews,
  revisions,
  sends,
  tags,
  threads,
} from "../db/schema.ts";
import { run } from "../main.ts";
import { createApp } from "../server/app.ts";
import { createToken, SESSION_MS } from "../server/auth/tokens.ts";
import * as executors from "../server/publish/executor.ts";
import * as rendering from "../server/publish/render.ts";
import { storedVerdictReason, storeVerdictBlock } from "../server/routes/stored-verdict-test-support.ts";
import { initializeServerState, serverConfig, startServer } from "../server/serve.ts";
import { writeSecretFile } from "../state/files.ts";
import { BlobStore } from "../store/blobs.ts";
import { workInThread } from "../test/in-thread-worker.ts";
import { mp4 } from "../test/recording.ts";
import { lockAttach } from "./attach/lock.ts";
import { publishCommand } from "./commands/publish.ts";
import { confirmDirect, takeDirect } from "./direct/index.ts";
import { directFixture } from "./direct-test-support.ts";
import { apiRequest } from "./http.ts";
import * as pauses from "./pause.ts";
import { localTarget, resolveTarget } from "./target.ts";

vi.mock("../server/publish/executor.ts", async (original) => ({
  ...(await original<typeof import("../server/publish/executor.ts")>()),
}));

let templates: string;
beforeAll(async () => {
  templates = await mkdtemp(join(tmpdir(), "recense-attach-seed-"));
  // Separate identities for laptop and hub; close SQLite before copying its state per case.
  for (const name of ["laptop", "hub"]) {
    const state = await initializeServerState(join(templates, name));
    await state.db.close();
  }
});
afterAll(async () => {
  await rm(templates, { recursive: true, force: true });
});

describe.each(["HTTP", "in-process"])("%s transport", (mode) => {
  async function fixture() {
    const f = await directFixture();
    workInThread(executors);
    const hubDir = join(f.dir, "hub");
    const hubConfigDir = join(f.dir, "hub-config", "recense");
    await cp(join(templates, "laptop"), f.stateDir, { recursive: true });
    await cp(join(templates, "hub"), hubDir, { recursive: true });
    const apps = new Map<string, ReturnType<typeof createApp>>();
    if (mode === "in-process")
      vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const app = apps.get(url.origin);
        if (!app) throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
        request.headers.set("Host", url.host);
        return app.fetch(request);
      });
    async function start(stateDir: string, port: number) {
      if (mode === "HTTP") return startServer({ stateDir, host: "127.0.0.1", port: 0 });
      const state = await initializeServerState(stateDir);
      const config = serverConfig("127.0.0.1", port, f.dir);
      const url = config.baseUrl;
      apps.set(url, createApp({ ...state, config, now: () => Date.now() }));
      writeSecretFile(join(stateDir, "server.json"), JSON.stringify({ url, pid: process.pid, key: config.serverKey }));
      let closed = false;
      return {
        url,
        close: async () => {
          if (closed) return;
          closed = true;
          apps.delete(url);
          await state.db.close();
          await rm(join(stateDir, "server.json"), { force: true });
        },
      };
    }
    const laptop = await start(f.stateDir, 3637);
    f.cleanup.push(laptop.close);
    const hub = await start(hubDir, 3638);
    f.cleanup.push(hub.close);
    writeSecretFile(join(hubConfigDir, "config.json"), JSON.stringify({ docRoots: [f.source] }));
    const pairing = PairingCreated.parse(
      await apiRequest(hubDir, await localTarget(hubDir, hub.url, "admin"), "/pairings", {
        method: "POST",
        body: { purpose: "machine" },
      }),
    );
    async function command(args: string[]) {
      const out = f.output();
      const cwd = vi.spyOn(process, "cwd").mockReturnValue(f.source);
      let code: number;
      try {
        code = await run(args, out.io);
      } finally {
        cwd.mockRestore();
      }
      return { ...out, code, text: out.stderr.join("") };
    }
    let reviewer: ReturnType<typeof f.reviewer> | undefined;
    return { ...f, hub, hubDir, hubConfigDir, laptop, pairing, command, reviewer: () => (reviewer ??= f.reviewer()) };
  }

  async function feedback(
    f: Awaited<ReturnType<typeof fixture>>,
    reviewId: string,
    target: Target = { kind: "review" },
  ) {
    const reviewer = await f.reviewer();
    const thread = await reviewer.request(`/reviews/${reviewId}/threads`, {
      revision: 1,
      target,
      body: "Synthetic feedback",
    });
    expect(thread.status).toBe(201);
    const send = await reviewer.request(`/reviews/${reviewId}/sends`, { kind: "go", revision: 1, mode: "fix-clear" });
    expect(send.status).toBe(201);
    return reviewer;
  }

  async function hubReviewerHeaders(f: Awaited<ReturnType<typeof fixture>>) {
    const state = await initializeServerState(f.hubDir);
    f.cleanup.push(() => state.db.close());
    const device = await state.db.query((q) =>
      q
        .insert(devices)
        .values({ ownerId: state.ownerId, kind: "browser", name: "Synthetic reviewer" })
        .returning()
        .get(),
    );
    const session = await createToken(state.db, state.ownerId, "reviewer", {
      deviceId: device?.id,
      expiresAt: Date.now() + SESSION_MS,
    });
    return { Cookie: `recense_session=${session.secret}` };
  }

  async function writeRecording(f: Awaited<ReturnType<typeof fixture>>, screenshot?: Buffer) {
    const manifest = JSON.parse(await readFile(f.manifest, "utf8"));
    manifest.writeup.overview = "![Recorded flow](clip.mp4)";
    manifest.media = [{ path: "clip.mp4" }];
    await writeFile(join(f.source, "clip.mp4"), mp4);
    if (screenshot) {
      manifest.writeup.overview += "\n\n![Still frame](frame.png)";
      manifest.media.push({ path: "frame.png" });
      await writeFile(join(f.source, "frame.png"), screenshot);
    }
    await writeFile(f.manifest, JSON.stringify(manifest));
    return createHash("sha256").update(mp4).digest("hex");
  }

  async function expectHubRecording(f: Awaited<ReturnType<typeof fixture>>, reviewId: string, hash: string) {
    const headers = await hubReviewerHeaders(f);
    const response = await fetch(`${f.hub.url}/api/v1/reviews/${reviewId}/revisions/1`, { headers });
    const view = RevisionView.parse(await response.json());
    const html = view.writeup.sections.find((s) => s.key === "overview")?.blocks[0]?.html;
    expect(html).toContain(`/api/v1/media/${hash}`);
    expect(html).not.toMatch(/width=|height=|recense-media-sized/);
    for (const [range, start, end] of [
      ["bytes=0-", 0, mp4.length - 1],
      ["bytes=65-98", 65, 98],
    ] as const) {
      const slice = await fetch(`${f.hub.url}/api/v1/media/${hash}`, { headers: { ...headers, Range: range } });
      expect(slice.status).toBe(206);
      expect(slice.headers.get("Content-Type")).toBe("video/mp4");
      expect(slice.headers.get("Content-Range")).toBe(`bytes ${start}-${end}/${mp4.length}`);
      expect(Buffer.from(await slice.arrayBuffer())).toEqual(mp4.subarray(start, end + 1));
    }
  }

  test("attach uploads a writeup recording and the hub serves seeks from its imported review", async () => {
    const f = await fixture();
    const hash = await writeRecording(f);
    const { result } = await f.publish();
    const blob = `${f.hub.url}/api/v1/blobs/${hash}`;
    const requests = vi.spyOn(globalThis, "fetch");
    const attached = await f.command(["attach", f.pairing.url]);
    expect(attached.code, attached.text).toBe(0);
    expect(attached.text).toContain("copied 1 reviews, skipped 0.");
    expect(requests.mock.calls.some(([url, init]) => String(url) === blob && init?.method === "PUT")).toBe(true);
    await expectHubRecording(f, result.reviewId, hash);
  });

  test("attach requires a compatible hub and carries the removal marker without requesting the deleted bytes", async () => {
    const f = await fixture();
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489", "hex");
    const hashes = [await writeRecording(f, png), createHash("sha256").update(png).digest("hex")];
    const { result } = await f.publish();
    const local = await f.reviewer();
    await local.db.query((q) =>
      q
        .update(revisions)
        .set({ createdAt: Date.now() - 2 * 86_400_000 })
        .where(and(eq(revisions.ownerId, local.ownerId), eq(revisions.reviewId, result.reviewId))),
    );
    const removed = await local.request("/storage/media-removal", { kind: "media", olderThanDays: 1 });
    expect(await removed.json()).toMatchObject({ files: 2, bytes: mp4.length + png.length });
    const path = `/reviews/${result.reviewId}/revisions/1`;
    const before = RevisionView.parse(await (await local.request(path)).json());
    const fetcher = globalThis.fetch;
    const older = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const response = await fetcher(input, init);
      if (String(input) !== `${f.hub.url}/api/v1/capabilities`) return response;
      const caps = Capabilities.parse(await response.json());
      return Response.json({ ...caps, features: caps.features.filter((name) => name !== REMOVED_MEDIA_FEATURE) });
    });
    const refused = await f.command(["attach", f.pairing.url]);
    expect(refused.code).toBe(1);
    expect(refused.text).toContain("Update the hub and retry.");
    expect(older.mock.calls.some(([url]) => String(url).endsWith("/import"))).toBe(false);
    older.mockRestore();
    const requests = vi.spyOn(globalThis, "fetch");
    const attached = await f.command(["attach", f.pairing.url]);
    expect(attached.code, attached.text).toBe(0);
    const sent = requests.mock.calls.find(([url]) => String(url).endsWith("/import"));
    const bundle = JSON.parse(String(sent?.[1]?.body));
    const headers = await hubReviewerHeaders(f);
    const response = await fetch(`${f.hub.url}/api/v1${path}`, { headers });
    const imported = RevisionView.parse(await response.json());
    expect(imported.removedMedia).toEqual(before.removedMedia);
    const blocks = imported.writeup.sections.find((s) => s.key === "overview")?.blocks;
    for (const hash of hashes) {
      expect(requests.mock.calls.some(([url]) => String(url).endsWith(`/blobs/${hash}`))).toBe(false);
      expect(bundle.files).toContainEqual(
        expect.objectContaining({ removedBlob: hash, removedAt: expect.any(Number), newBlob: null }),
      );
      expect(blocks?.some((block) => block.html.includes(`data-removed="${hash}"`))).toBe(true);
      expect(blocks?.some((block) => block.html.includes(`src="/api/v1/media/${hash}"`))).toBe(false);
      expect((await fetch(`${f.hub.url}/api/v1/media/${hash}`, { headers })).status).toBe(404);
    }
  });

  test("publishing after attach uploads the recording and serves both ranges from the hub", async () => {
    const f = await fixture();
    const attached = await f.command(["attach", f.pairing.url]);
    expect(attached.code, attached.text).toBe(0);
    const hash = await writeRecording(f);
    const blob = `${f.hub.url}/api/v1/blobs/${hash}`;
    const requests = vi.spyOn(globalThis, "fetch");
    const { result } = await f.publish();
    expect(requests.mock.calls.some(([url, init]) => String(url) === blob && init?.method === "PUT")).toBe(true);
    await expectHubRecording(f, result.reviewId, hash);
  });

  test("attach keeps sent feedback on a stored verdict block in the hub copy", async () => {
    const f = await fixture();
    const manifest = JSON.parse(await readFile(f.manifest, "utf8"));
    manifest.writeup.review = { level: "everything", reason: storedVerdictReason };
    await writeFile(f.manifest, JSON.stringify(manifest));
    const {
      result: { reviewId },
    } = await f.publish();
    const local = await f.reviewer();
    const path = `/reviews/${reviewId}/revisions/1`;
    const view = RevisionView.parse(await (await local.request(path)).json());
    const target = await storeVerdictBlock(local, local.ownerId, reviewId, view.writeup);
    await feedback(f, reviewId, target);
    const origin = RevisionView.parse(await (await local.request(path)).json());
    expect(origin.threads).toHaveLength(1);
    expect(origin.threads[0]?.placement).toMatchObject({
      status: "placed",
      location: { kind: "writeup-span", blockId: target.blockId },
    });
    const attached = await f.command(["attach", f.pairing.url]);
    expect(attached.code, attached.text).toBe(0);
    expect(attached.text).toContain("copied 1 reviews, skipped 0.");
    const headers = await hubReviewerHeaders(f);
    const url = `${f.hub.url}/api/v1${path}`;
    const copied = RevisionView.parse(await (await fetch(url, { headers })).json());
    expect(copied.threads.map((thread) => thread.placement)).toEqual(origin.threads.map((thread) => thread.placement));
    const download = await fetch(`${url}/download?comments=1`, { headers });
    expect(download.status).toBe(200);
    const html = await download.text();
    expect(html).toContain("Synthetic feedback");
    expect(html).toContain("The writeup no longer shows the text this comment is on.");
    expect(html).not.toContain(storedVerdictReason);
    expect(html).not.toContain("Read everything.");
  });

  test.each([true, false])("attach copies Needs you feedback according to hub support (%s)", async (supported) => {
    const f = await fixture();
    const manifest = JSON.parse(await readFile(f.manifest, "utf8"));
    manifest.writeup.needsYou = [
      { kind: "decide", text: "Group the seeds?" },
      { kind: "accept", text: "Keep both trays?" },
      { kind: "answer", text: "Which label?" },
      { kind: "confirm-drift", text: "Keep the new count?" },
    ];
    await writeFile(f.manifest, JSON.stringify(manifest));
    const approved = (await f.publish("approved")).result.reviewId;
    const sent = (await f.publish("sent")).result.reviewId;
    const local = await f.reviewer();
    const path = (id: string) => `/reviews/${id}/revisions/1`;
    const view = RevisionView.parse(await (await local.request(path(approved))).json());
    expect(view.writeup.needsYou?.map((row) => row.kind)).toEqual(["decide", "accept", "answer", "confirm-drift"]);
    expect(view.writeup.needsYou?.map((row) => row.question?.open)).toEqual([true, true, true, true]);
    async function answer(id: string, index: number, choices: string[], body = "") {
      const questionId = view.writeup.needsYou?.[index]?.question?.id;
      const response = await local.request(`/reviews/${id}/threads`, {
        revision: 1,
        target: { kind: "question", path: NEEDS_YOU_PATH, questionId },
        answer: { choices },
        body,
      });
      expect(response.status).toBe(201);
      return ThreadCreated.parse(await response.json());
    }
    const first = await answer(approved, 0, ["yes"]);
    await answer(approved, 1, ["yes"]);
    expect((await local.request(`/reviews/${approved}/sends`, { revision: 1, kind: "approve" })).status).toBe(201);
    const reply = await f.command(["reply", first.commentId, "--status", "explained", "--body", "Grouped."]);
    expect(reply.code, reply.text).toBe(0);
    await answer(sent, 0, ["no"], "Keep separate.");
    await answer(sent, 1, ["yes"]);
    const intro = "Answer to a Needs you row. The agent wrote the row:\n\n> ";
    const prefix = `${intro}Which label?\n\nReviewer's answer:\n`;
    const padding = "a".repeat(LIMITS.commentBodyChars - prefix.length - 1);
    await answer(sent, 2, [], `${padding}🌱`);
    expect((await local.request(`/reviews/${sent}/sends`, { revision: 1, kind: "go" })).status).toBe(201);
    await answer(sent, 3, ["no"], "Count again.");
    manifest.writeup.needsYou[3].kind = "answer";
    await writeFile(f.manifest, JSON.stringify(manifest));
    expect((await f.publish("sent")).result.revision).toBe(2);
    const fetcher = globalThis.fetch;
    const requests = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const response = await fetcher(input, init);
      if (supported || String(input) !== `${f.hub.url}/api/v1/capabilities`) return response;
      const caps = Capabilities.parse(await response.json());
      return Response.json({
        ...caps,
        features: caps.features.filter((name) => name !== NEEDS_YOU_FEATURE && name !== QUESTIONS_FEATURE),
      });
    });
    const attached = await f.command(["attach", f.pairing.url]);
    expect(attached.code, attached.text).toBe(0);
    expect(attached.text).toContain("copied 2 reviews, skipped 0.");
    const notices = attached.stderr.filter((line) => line.includes("Needs you"));
    expect(notices).toHaveLength(supported ? 0 : 1);
    if (!supported)
      expect(notices[0]).toContain("5 threads copied as whole-review comments, 2 answers on approvals left out.");
    const copies = requests.mock.calls.filter(([url]) => String(url).endsWith("/import"));
    expect(copies).toHaveLength(2);
    for (const [, init] of copies) {
      const json = String(init?.body);
      expect(json.includes('"needsYouQuestions":true')).toBe(supported);
      expect(json.includes(NEEDS_YOU_PATH)).toBe(supported);
      expect(json.includes('"answer":')).toBe(supported);
    }
    const headers = await hubReviewerHeaders(f);
    const read = async (id: string) =>
      RevisionView.parse(await (await fetch(`${f.hub.url}/api/v1${path(id)}`, { headers })).json());
    const copied = await read(approved);
    expect(copied.threads).toHaveLength(supported ? 2 : 1);
    expect(copied.writeup.needsYou?.map((row) => row.question?.open)).toEqual(
      supported ? [false, false, true, true] : [undefined, undefined, undefined, undefined],
    );
    expect(copied.threads[0]?.id).toBe(first.threadId);
    expect(copied.threads[0]?.comments.at(-1)).toMatchObject({ author: "agent", body: "Grouped." });
    if (supported) {
      expect(copied.threads[0]?.target).toMatchObject({ kind: "question", path: NEEDS_YOU_PATH });
      expect(copied.threads[0]?.comments[0]).toMatchObject({
        id: first.commentId,
        sent: true,
        answer: { choices: [NEEDS_YOU_OPTIONS[0]] },
      });
    } else {
      expect(copied.threads[0]?.target).toEqual({ kind: "review" });
      expect(copied.threads[0]?.comments).toHaveLength(1);
    }
    const feedback = async (id: string) =>
      WaitResult.parse(JSON.parse((await f.command(["feedback", id])).stdout.join("")));
    const approval = await feedback(approved);
    expect(approval.kind).toBe("approve");
    if (supported) expect(approval).toMatchObject({ answers: [{ needsYou: "decide" }, { needsYou: "accept" }] });
    else expect(approval).not.toHaveProperty("answers");
    const go = await feedback(sent);
    if (go.kind !== "go") throw new Error("Missing feedback");
    const draft = (await read(sent)).threads[3];
    if (supported) {
      expect(go.comments).toMatchObject([
        { answer: { needsYou: "decide", choices: [NEEDS_YOU_OPTIONS[1]], note: "Keep separate." } },
        { answer: { needsYou: "accept", choices: [NEEDS_YOU_OPTIONS[0]] } },
        { answer: { needsYou: "answer", note: `${padding}🌱` } },
      ]);
      expect(draft).toMatchObject({
        needsYou: { kind: "confirm-drift" },
        comments: [{ sent: false, body: "Count again.", answer: { choices: [NEEDS_YOU_OPTIONS[1]] } }],
      });
    } else {
      expect(go.comments.map((comment) => comment.body)).toEqual([
        `${intro}Group the seeds?\n\nReviewer's choice: Decline\nReviewer's note:\nKeep separate.`,
        `${intro}Keep both trays?\n\nReviewer's choice: Accept`,
        prefix + padding,
      ]);
      for (const comment of go.comments) {
        expect(comment.target).toEqual({ kind: "review" });
        expect(comment).not.toHaveProperty("answer");
      }
      expect(draft).toMatchObject({
        target: { kind: "review" },
        comments: [
          {
            sent: false,
            body: `${intro}Keep the new count?\n\nReviewer's choice: none\nSet aside: Decline\nReviewer's note:\nCount again.`,
          },
        ],
      });
      expect(draft?.comments[0]).not.toHaveProperty("answer");
    }
    const originals = await local.db.read((q) =>
      q
        .select()
        .from(comments)
        .where(and(eq(comments.ownerId, local.ownerId), eq(comments.reviewId, approved))),
    );
    expect(originals.filter((c) => c.answer)).toHaveLength(2);
    const originalDraft = await local.db.read((q) =>
      q
        .select()
        .from(comments)
        .where(and(eq(comments.ownerId, local.ownerId), eq(comments.reviewId, sent))),
    );
    expect(originalDraft.find((row) => row.sendId === null)).toMatchObject({
      body: "Count again.",
      answer: { choices: [] },
    });
  });

  test("attach keeps the options shown on a waiting approval for the hub's wait result", async () => {
    const f = await fixture();
    const manifest = JSON.parse(await readFile(f.manifest, "utf8"));
    const prompt = "How many trays?";
    const choice = { id: "two", label: "Two trays" };
    const options = [
      { ...choice, recommended: true },
      { id: "four", label: "Four trays" },
    ];
    manifest.writeup.needsYou = [{ kind: "decide", text: prompt, options }];
    await writeFile(f.manifest, JSON.stringify(manifest));
    const { reviewId } = (await f.publish()).result;
    const local = await f.reviewer();
    const view = RevisionView.parse(await (await local.request(`/reviews/${reviewId}/revisions/1`)).json());
    const questionId = view.writeup.needsYou?.[0]?.question?.id;
    const approval = await local.request(`/reviews/${reviewId}/sends`, {
      revision: 1,
      kind: "approve",
      optionsShown: true,
    });
    expect(approval.status).toBe(201);
    const attached = await f.command(["attach", f.pairing.url]);
    expect(attached.code, attached.text).toBe(0);
    const hub = await initializeServerState(f.hubDir);
    f.cleanup.push(() => hub.db.close());
    const copied = await hub.db.read((q) =>
      q
        .select()
        .from(sends)
        .where(and(eq(sends.ownerId, hub.ownerId), eq(sends.reviewId, reviewId))),
    );
    expect(copied).toMatchObject([{ kind: "approve", optionsShown: true }]);
    const wait = await f.command(["wait", reviewId, "--timeout", "1"]);
    expect(wait.code, wait.text).toBe(0);
    expect(WaitResult.parse(JSON.parse(wait.stdout.join("")))).toMatchObject({
      kind: "approve",
      openRecommendations: [{ questionId, prompt, choice }],
    });
  });

  test("attach counts unanswered option reviews once when an answers-only hub loses a reply", async () => {
    const f = await fixture();
    const manifest = JSON.parse(await readFile(f.manifest, "utf8"));
    const options = [
      { id: "two", label: "Two", recommended: true },
      { id: "four", label: "Four" },
    ];
    manifest.writeup.needsYou = [
      { kind: "decide", text: "How many trays?", options },
      { kind: "decide", text: "How many shelves?", options },
    ];
    await writeFile(f.manifest, JSON.stringify(manifest));
    await f.publish("trays");
    await f.publish("shelves");
    const fetcher = globalThis.fetch;
    const imports: number[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const response = await fetcher(input, init);
      if (String(input) === `${f.hub.url}/api/v1/capabilities`) {
        const caps = Capabilities.parse(await response.json());
        return Response.json({ ...caps, features: caps.features.filter((name) => name !== NEEDS_YOU_OPTIONS_FEATURE) });
      }
      if (String(input).endsWith("/import")) {
        imports.push(response.status);
        if (imports.length === 1) throw new TypeError("Synthetic response lost after commit");
      }
      return response;
    });
    const attached = await f.command(["attach", f.pairing.url]);
    expect(attached.code, attached.text).toBe(0);
    expect(imports).toEqual([201, 200, 201]);
    expect(attached.stderr.filter((line) => line.includes("Needs you"))).toEqual([
      "recense: this hub does not support options on Needs you rows. Accept and Decline replace options in 2 reviews.\n",
    ]);
    const repeated = await f.command(["attach", f.pairing.url]);
    expect(repeated.code, repeated.text).toBe(0);
    expect(repeated.text).not.toContain("Needs you");
  });

  test("attach converts only threads that ever offered options on an answers-only hub", async () => {
    const f = await fixture();
    const manifest = JSON.parse(await readFile(f.manifest, "utf8"));
    const options = [
      { id: "two", label: "Two", recommended: true },
      { id: "four", label: "**Four**" },
      { id: "empty", label: "none" },
      { id: "old", label: "[Old](plan.md)" },
    ];
    manifest.writeup.needsYou = [
      { kind: "decide", text: "How many trays?", options },
      { kind: "accept", text: "Keep both shelves?" },
    ];
    await writeFile(f.manifest, JSON.stringify(manifest));
    const { reviewId } = (await f.publish()).result;
    const local = await f.reviewer();
    const path = `/reviews/${reviewId}/revisions/1`;
    const view = RevisionView.parse(await (await local.request(path)).json());
    const ids = [];
    for (const row of view.writeup.needsYou ?? []) {
      const response = await local.request(`/reviews/${reviewId}/threads`, {
        revision: 1,
        target: { kind: "question", path: NEEDS_YOU_PATH, questionId: row.question?.id },
        answer: { choices: [row.options ? "two" : "yes"] },
        body: "",
      });
      expect(response.status).toBe(201);
      ids.push(ThreadCreated.parse(await response.json()).threadId);
    }
    expect((await local.request(`/reviews/${reviewId}/sends`, { revision: 1, kind: "approve" })).status).toBe(201);
    const wait = await f.command(["wait", reviewId, "--timeout", "1"]);
    expect(wait.code, wait.text).toBe(0);
    expect(WaitResult.parse(JSON.parse(wait.stdout.join("")))).toMatchObject({
      kind: "approve",
      answers: [
        { type: "one", choices: [{ id: "two", label: "Two" }], line: "Two." },
        { type: "yes-no", choices: [NEEDS_YOU_OPTIONS[0]] },
      ],
    });
    expect(
      (
        await local.request(`/threads/${ids[0]}/comments`, {
          revision: 1,
          body: "Count again.",
          answer: { choices: ["four"] },
        })
      ).status,
    ).toBe(201);
    expect((await local.request(`/reviews/${reviewId}/sends`, { revision: 1, kind: "go" })).status).toBe(201);
    const sent = await f.command(["wait", reviewId, "--timeout", "1"]);
    expect(sent.code, sent.text).toBe(0);
    expect(WaitResult.parse(JSON.parse(sent.stdout.join("")))).toMatchObject({
      kind: "go",
      comments: [
        {
          answer: { type: "one", choices: [{ id: "four", label: "**Four**" }], line: "**Four**. Note: Count again." },
        },
      ],
    });
    for (const choice of ["empty", "old"]) {
      const response = await local.request(`/threads/${ids[0]}/comments`, {
        revision: 1,
        body: "Check first.",
        answer: { choices: [choice] },
      });
      expect(response.status).toBe(201);
    }
    expect((await local.request(`/reviews/${reviewId}/sends`, { revision: 1, kind: "go" })).status).toBe(201);
    const draft = await local.request(`/threads/${ids[0]}/comments`, {
      revision: 1,
      body: "Try again.",
      answer: { choices: ["old"] },
    });
    expect(draft.status).toBe(201);
    delete manifest.writeup.needsYou[0].options;
    await writeFile(f.manifest, JSON.stringify(manifest));
    expect((await f.publish()).result.revision).toBe(2);

    const fetcher = globalThis.fetch;
    const requests = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const response = await fetcher(input, init);
      if (String(input) !== `${f.hub.url}/api/v1/capabilities`) return response;
      const caps = Capabilities.parse(await response.json());
      return Response.json({ ...caps, features: caps.features.filter((name) => name !== NEEDS_YOU_OPTIONS_FEATURE) });
    });
    const attached = await f.command(["attach", f.pairing.url]);
    expect(attached.code, attached.text).toBe(0);
    expect(attached.stderr.filter((line) => line.includes("Needs you"))).toEqual([
      "recense: this hub does not support options on Needs you rows. Accept and Decline replace options in 1 review, 1 thread copied as whole-review comments, 1 answer on approvals left out.\n",
    ]);
    const imported = requests.mock.calls.find(([url]) => String(url).endsWith("/import"));
    const bundle = ImportBundle.parse(JSON.parse(String(imported?.[1]?.body)));
    expect(bundle.revisions).toMatchObject([{ needsYouQuestions: true }, { needsYouQuestions: true }]);
    expect(bundle.threads).toMatchObject([
      { target: { kind: "review" } },
      { target: { kind: "question", path: NEEDS_YOU_PATH } },
    ]);
    expect(bundle.comments[0]).toMatchObject({ answer: { choices: [NEEDS_YOU_OPTIONS[0]] } });
    const intro = "Answer to a Needs you row. The agent wrote the row:\n\n> How many trays?\n\n";
    expect(bundle.comments.slice(1).map((comment) => comment.body)).toEqual([
      `${intro}Reviewer's choice, in the agent's words:\n> \`**Four**\`\n\nReviewer's note:\nCount again.`,
      `${intro}Reviewer's choice, in the agent's words:\n> \`none\`\n\nReviewer's note:\nCheck first.`,
      `${intro}Reviewer's choice, in the agent's words:\n> \`[Old](plan.md)\`\n\nReviewer's note:\nCheck first.`,
      `${intro}Reviewer's choice: none\nSet aside, in the agent's words:\n> \`[Old](plan.md)\`\n\nReviewer's note:\nTry again.`,
    ]);
  });

  test("attach reports converted notes and omitted answers once when the hub loses its import reply", async () => {
    const f = await fixture();
    const manifest = JSON.parse(await readFile(f.manifest, "utf8"));
    manifest.writeup.needsYou = [
      { kind: "accept", text: "Keep both trays?" },
      { kind: "decide", text: "Group the seeds?" },
    ];
    await writeFile(f.manifest, JSON.stringify(manifest));
    const { reviewId } = (await f.publish()).result;
    const local = await f.reviewer();
    const path = `/reviews/${reviewId}/revisions/1`;
    const view = RevisionView.parse(await (await local.request(path)).json());
    for (const [index, row] of (view.writeup.needsYou ?? []).entries()) {
      const response = await local.request(`/reviews/${reviewId}/threads`, {
        revision: 1,
        target: { kind: "question", path: NEEDS_YOU_PATH, questionId: row.question?.id },
        answer: { choices: index === 0 ? ["yes"] : [] },
        body: index === 0 ? "" : "Check the sizes.",
      });
      expect(response.status).toBe(201);
      if (index === 0)
        expect((await local.request(`/reviews/${reviewId}/sends`, { revision: 1, kind: "approve" })).status).toBe(201);
    }
    const fetcher = globalThis.fetch;
    const imports: number[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const response = await fetcher(input, init);
      if (String(input) === `${f.hub.url}/api/v1/capabilities`) {
        const caps = Capabilities.parse(await response.json());
        return Response.json({ ...caps, features: caps.features.filter((name) => name !== NEEDS_YOU_FEATURE) });
      }
      if (String(input).endsWith("/import")) {
        imports.push(response.status);
        if (imports.length % 2) throw new TypeError("Synthetic response lost after commit");
      }
      return response;
    });
    const attached = await f.command(["attach", f.pairing.url]);
    expect(attached.code, attached.text).toBe(0);
    expect(imports).toEqual([201, 200]);
    expect(attached.text).toContain("copied 0 reviews, skipped 1.");
    expect(attached.stderr.filter((line) => line.includes("Needs you"))).toEqual([
      "recense: this hub does not support Needs you answers. 1 thread copied as whole-review comments, 1 answer on approvals left out.\n",
    ]);
    const headers = await hubReviewerHeaders(f);
    const copy = RevisionView.parse(await (await fetch(`${f.hub.url}/api/v1${path}`, { headers })).json());
    expect(copy.threads[0]?.comments[0]?.body).toBe(
      "Answer to a Needs you row. The agent wrote the row:\n\n> Group the seeds?\n\nReviewer's choice: none\nReviewer's note:\nCheck the sizes.",
    );
    const repeated = await f.command(["attach", f.pairing.url]);
    expect(repeated.code, repeated.text).toBe(0);
    expect(imports).toEqual([201, 200, 200, 200]);
    expect(repeated.text).toContain("copied 0 reviews, skipped 1.");
    expect(repeated.text).not.toContain("Needs you");
  });

  test.each([false, true])(
    "attach copies set-aside choices according to hub support for historical choices (%s)",
    async (supported) => {
      const f = await fixture();
      const manifest = JSON.parse(await readFile(f.manifest, "utf8"));
      const path = "choices.json";
      manifest.files.push({ path, role: "questions" });
      await writeFile(f.manifest, JSON.stringify(manifest));
      const alpha = { id: "a", label: "Alpha" };
      const gamma = { id: "c", label: "Gamma" };
      async function publish(option: typeof alpha) {
        const question = {
          id: "pick",
          type: "one",
          prompt: "Choose one.",
          options: [option, { id: "b", label: "Beta" }],
        };
        await writeFile(join(f.source, path), JSON.stringify({ version: 1, questions: [question] }));
        return (await f.publish()).result.reviewId;
      }
      const reviewId = await publish(alpha);
      const local = await f.reviewer();
      const created = await local.request(`/reviews/${reviewId}/threads`, {
        revision: 1,
        target: { kind: "question", path, questionId: "pick" },
        body: "",
        answer: { choices: ["a"] },
      });
      const { commentId } = ThreadCreated.parse(await created.json());
      expect(await publish(gamma)).toBe(reviewId);
      const edit = await local.app.request(`http://127.0.0.1:3636/api/v1/comments/${commentId}`, {
        method: "PATCH",
        headers: local.headers(),
        body: JSON.stringify({ revision: 2, body: "", answer: { choices: ["c"] } }),
      });
      expect(edit.status).toBe(204);
      // Both choices are now set aside. Only Gamma belongs to the answer's version.
      expect(await publish(alpha)).toBe(reviewId);
      const fetcher = globalThis.fetch;
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const response = await fetcher(input, init);
        if (supported || String(input) !== `${f.hub.url}/api/v1/capabilities`) return response;
        const caps = Capabilities.parse(await response.json());
        return Response.json({
          ...caps,
          features: caps.features.filter((name) => name !== HISTORICAL_ANSWER_CHOICES_FEATURE),
        });
      });
      const attached = await f.command(["attach", f.pairing.url]);
      expect(attached.code, attached.text).toBe(0);
      const url = `${f.hub.url}/api/v1/reviews/${reviewId}/revisions/3`;
      const copied = RevisionView.parse(await (await fetch(url, { headers: await hubReviewerHeaders(f) })).json());
      expect(copied.threads[0]?.comments[0]?.answer).toEqual({
        choices: [],
        dropped: supported ? [alpha, gamma] : [gamma],
      });
      const original = await local.db.read((q) =>
        q
          .select()
          .from(comments)
          .where(and(eq(comments.ownerId, local.ownerId), eq(comments.id, commentId)))
          .get(),
      );
      expect(original?.answer?.dropped).toEqual([alpha, gamma]);
    },
  );

  test("attach holds picks before any upload to an old hub and preserves a followed pick on retry", async () => {
    const f = await fixture();
    const manifest = JSON.parse(await readFile(f.manifest, "utf8"));
    const path = "garden.json";
    manifest.files.push({ path, role: "questions" });
    await writeFile(f.manifest, JSON.stringify(manifest));
    const question = { id: "plant", type: "yes-no", prompt: "Plant now?" };
    await writeFile(join(f.source, path), JSON.stringify({ version: 1, questions: [question] }));
    const { reviewId, revision } = (await f.publish()).result;
    const local = await f.reviewer();
    const { code } = GrantIssued.parse(
      await (await local.request(`/reviews/${reviewId}/grants`, { scopes: ["pick"] })).json(),
    );
    const target = { kind: "question", path, questionId: question.id };
    const body = "The soil is warm.";
    const file = join(f.source, "picks.json");
    await writeFile(
      file,
      JSON.stringify({ revision, label: "Garden", comments: [{ target, body, pick: { choices: ["yes"] } }] }),
    );
    const opinion = await f.command(["opinion", `/r/${reviewId}`, "--code", code, "--post", file]);
    expect(opinion.code).toBe(0);
    const { contributor, posted } = ContributionResult.parse(JSON.parse(opinion.stdout.join("")));
    const send = (extra: object) => local.request(`/reviews/${reviewId}/sends`, { kind: "go", revision, ...extra });
    expect((await send({ instruction: "Check the forecast." })).status).toBe(201);
    const direct = await takeDirect(f.stateDir, reviewId, 0);
    expect(direct).toMatchObject({ kind: "go", picks: [{ contributor, reasons: body, stands: false }] });
    if (direct.kind !== "go") throw new Error("Missing delivery");
    await confirmDirect(f.stateDir, direct.deliveryId);
    expect((await send({ followPicks: [posted[0]?.commentId] })).status).toBe(201);

    const fetcher = globalThis.fetch;
    const older = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const response = await fetcher(input, init);
      if (String(input) !== `${f.hub.url}/api/v1/capabilities`) return response;
      const caps = Capabilities.parse(await response.json());
      return Response.json({ ...caps, features: caps.features.filter((name) => name !== CONTRIBUTOR_PICKS_FEATURE) });
    });
    const attach = () => f.command(["attach", f.pairing.url]);
    const held = await attach();
    expect(held.code).toBe(0);
    expect(held.stderr).toContain("recense: 1 item with contributor picks left out. Update the hub and retry.\n");
    expect(older.mock.calls.some(([url]) => /\/blobs\/|\/import$/.test(String(url)))).toBe(false);
    older.mockRestore();
    expect((await attach()).text).toContain("copied 1 reviews, skipped 0.");
    const feedback = await f.command(["feedback", reviewId]);
    expect(WaitResult.parse(JSON.parse(feedback.stdout.join("")))).toMatchObject({
      kind: "go",
      comments: [],
      picks: [
        { id: posted[0]?.commentId, contributor, stands: true, reasons: body, choices: [{ id: "yes", label: "Yes" }] },
      ],
    });
  });

  test("attach holds second opinions until supported and omits contributors without comments", async () => {
    const f = await fixture();
    const { reviewId, revision } = (await f.publish()).result;
    const local = await f.reviewer();
    const path = `/reviews/${reviewId}/revisions/${revision}`;
    const view = RevisionView.parse(await (await local.request(path)).json());
    const blockId = view.writeup.sections.find((s) => s.key === "overview")?.blocks[0]?.id;
    const issued = await local.request(`/reviews/${reviewId}/grants`, { scopes: ["comment"] });
    const { code, grant } = GrantIssued.parse(await issued.json());
    const batch = {
      revision,
      label: "Garden",
      summary: "Check the plan.",
      comments: [{ target: { kind: "writeup-span", blockId, quote: "overview" }, body: "Add a diagram." }],
    };
    const file = join(f.source, "comments.json");
    await writeFile(file, JSON.stringify(batch));
    const opinion = await f.command(["opinion", `/r/${reviewId}`, "--code", code, "--post", file]);
    expect(opinion.code, opinion.text).toBe(0);
    const result = ContributionResult.parse(JSON.parse(opinion.stdout.join("")));
    expect(result.posted.map((row) => row.at)).toEqual([0, "summary"]);
    expect(result.contributor).toEqual({ name: local.instance.name, label: batch.label });

    // Repeated clears can leave more identities than the import limit, even with just two comments.
    await local.db.transaction((q) =>
      q.insert(contributors).values(
        Array.from({ length: LIMITS.itemContributorComments }, (_, i) => ({
          id: randomUUID(),
          ownerId: local.ownerId,
          reviewId,
          name: "Workshop",
          label: `Cleared ${i}`,
        })),
      ),
    );

    const fetcher = globalThis.fetch;
    const older = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const response = await fetcher(input, init);
      if (String(input) !== `${f.hub.url}/api/v1/capabilities`) return response;
      const caps = Capabilities.parse(await response.json());
      return Response.json({ ...caps, features: caps.features.filter((name) => name !== SECOND_OPINION_FEATURE) });
    });
    const attach = () => f.command(["attach", f.pairing.url]);
    const held = await attach();
    expect(held.code, held.text).toBe(0);
    expect(held.stderr).toContain("recense: 1 review with second opinions left out. Update the hub and retry.\n");
    expect(held.text).toContain("copied 0 reviews, skipped 1.");
    expect(older.mock.calls.some(([url]) => /\/blobs\/|\/import$/.test(String(url)))).toBe(false);
    expect(await takeDirect(f.stateDir, reviewId, 0)).toMatchObject({ kind: "pending" });
    older.mockRestore();

    const requests = vi.spyOn(globalThis, "fetch");
    const copied = await attach();
    expect(copied.code, copied.text).toBe(0);
    expect(copied.text).toContain("copied 1 reviews, skipped 0.");
    const json = String(requests.mock.calls.find(([url]) => String(url).endsWith("/import"))?.[1]?.body);
    expect(json).not.toContain(code);
    expect(json).not.toContain(grant.id);
    expect(json).not.toMatch(/"(grants|codeHash|grantId|tokenId)"/);
    const bundle = JSON.parse(json);
    expect(bundle.contributors).toEqual([
      { id: expect.any(String), reviewId, ...result.contributor, createdAt: expect.any(String) },
    ]);
    expect(bundle.comments).toMatchObject(
      result.posted.map(({ commentId }) => ({
        id: commentId,
        author: "contributor",
        contributorId: bundle.contributors[0].id,
      })),
    );
    const headers = await hubReviewerHeaders(f);
    const imported = RevisionView.parse(await (await fetch(`${f.hub.url}/api/v1${path}`, { headers })).json());
    for (const { threadId, commentId, at } of result.posted) {
      expect(imported.threads.find((thread) => thread.id === threadId)).toMatchObject({
        placement: { status: "placed" },
        comments: [
          {
            id: commentId,
            author: "contributor",
            contributor: result.contributor,
            body: at === "summary" ? batch.summary : batch.comments[at]?.body,
            sent: false,
            sentOn: null,
          },
        ],
      });
    }
  });

  test("an older hub copies only the reviewer-tagged item until it supports agent tags", async () => {
    const f = await fixture();
    const agentItem = (await f.publish("agent-tagged")).result.reviewId;
    const reviewerItem = (await f.publish("reviewer-tagged")).result.reviewId;
    const local = await f.reviewer();
    expect((await f.command(["tags", agentItem, "--add", "Evening"])).code).toBe(0);
    const { tag } = await createTag(local.ownerId, local.db, "Personal", Date.now());
    await addItemTag(local.ownerId, local.db, reviewerItem, tag.id, Date.now());

    const fetcher = globalThis.fetch;
    const olderHub = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const response = await fetcher(input, init);
      if (String(input) !== `${f.hub.url}/api/v1/capabilities`) return response;
      const caps = Capabilities.parse(await response.json());
      return Response.json({ ...caps, features: caps.features.filter((name) => name !== AGENT_TAGS_FEATURE) });
    });
    const attach = () => f.command(["attach", f.pairing.url]);
    const first = await attach();
    expect(first.code).toBe(1);
    expect(first.stderr).toContain(`recense: could not copy review ${agentItem}: Update the hub and retry.\n`);
    expect(first.text).toContain("copied 1 reviews, skipped 0.");
    const sent = olderHub.mock.calls.filter(([url]) => String(url) === `${f.hub.url}/api/v1/import`);
    expect(sent).toHaveLength(1);
    const bundle = JSON.parse(String(sent[0]?.[1]?.body));
    expect(bundle.review.id).toBe(reviewerItem);
    expect(bundle).not.toHaveProperty("agentTags");
    const localRow = await local.db.read((q) =>
      q
        .select()
        .from(reviews)
        .where(and(eq(reviews.ownerId, local.ownerId), eq(reviews.id, agentItem)))
        .get(),
    );
    expect(localRow?.movedToUrl).toBeNull();
    olderHub.mockRestore();

    const second = await attach();
    expect(second.code, second.text).toBe(0);
    expect(second.text).toContain("copied 1 reviews, skipped 1.");
    const hub = await initializeServerState(f.hubDir);
    f.cleanup.push(() => hub.db.close());
    const names = await hub.db.read((q) => q.select().from(tags).where(eq(tags.ownerId, hub.ownerId)));
    expect(names).toMatchObject([{ name: "Evening", createdBy: "agent", createdInstanceId: local.instance.id }]);
    const [evening] = names;
    if (!evening) throw new Error("Missing imported tag");
    const assignments = () => hub.db.read((q) => q.select().from(itemTags).where(eq(itemTags.ownerId, hub.ownerId)));
    expect(await assignments()).toMatchObject([{ itemId: agentItem, tagId: evening.id, addedBy: "agent" }]);
    await removeItemTag(hub.ownerId, hub.db, agentItem, evening.id);
    const repeated = await attach();
    expect(repeated.code, repeated.text).toBe(0);
    expect(repeated.text).toContain("copied 0 reviews, skipped 2.");
    expect(await assignments()).toEqual([]);
  });

  test.each(["first send", "resend"])("the hub's machine tag limit clears the local mark on a %s", async (send) => {
    const f = await fixture();
    const { reviewId } = (await f.publish()).result;
    expect((await f.command(["tags", reviewId, "--add", "Evening"])).code).toBe(0);
    const local = await f.reviewer();
    const hub = await initializeServerState(f.hubDir);
    f.cleanup.push(() => hub.db.close());
    await hub.db.query(async (q) => {
      await q.insert(instances).values(local.instance);
      await q.insert(tags).values(
        Array.from({ length: LIMITS.agentMachineTags }, (_, i) => ({
          ownerId: hub.ownerId,
          name: String(i),
          nameKey: String(i),
          createdBy: "agent" as const,
          createdInstanceId: local.instance.id,
        })),
      );
    });
    const localItem = and(eq(reviews.ownerId, local.ownerId), eq(reviews.id, reviewId));
    if (send === "resend")
      await local.db.query((q) =>
        q
          .update(reviews)
          .set({ movedToUrl: `${f.hub.url}/r/${reviewId}` })
          .where(localItem),
      );

    const result = await f.command(["attach", f.pairing.url]);
    expect(result.code).toBe(1);
    expect(result.text).toContain("copied 0 reviews, skipped 0.");
    expect(await local.db.read((q) => q.select().from(reviews).where(localItem).get())).toMatchObject({
      movedToUrl: null,
    });
    expect(result.stderr).toContain(
      `recense: could not copy review ${reviewId}: A machine can create at most ${LIMITS.agentMachineTags} tag names.\n`,
    );
    expect(await hub.db.read((q) => q.select().from(reviews).where(eq(reviews.ownerId, hub.ownerId)))).toEqual([]);
  });

  test("machine pairing prints attach instruction without a QR code", async () => {
    const f = await fixture();
    const out = f.output();
    out.io.env.RECENSE_HOME = f.hubDir;
    out.io.isTTY = true;
    expect(await run(["pair", "--machine"], out.io)).toBe(0);
    expect(out.stdout.join("")).toMatch(
      /^http.*\/pair#emp_.*\nThis link works only on this machine\. To attach another machine, run recense serve --tailscale\.\n[0-9A-Z]{4}-[0-9A-Z]{4}\nValid for 10 minutes, once\.\nOn the other machine, run: recense attach /,
    );
  });

  test.each([
    { feature: false, binned: true },
    { feature: false, binned: false },
    { feature: true, binned: true },
  ])("attach preserves the bin (hub feature=$feature, local binned=$binned)", async ({ feature, binned }) => {
    const f = await fixture();
    const { result } = await f.publish();
    const local = await f.reviewer();
    if (binned) expect((await local.request(`/reviews/${result.reviewId}/bin`, {})).status).toBe(204);
    const localRow = () =>
      local.db.read((q) =>
        q
          .select()
          .from(reviews)
          .where(and(eq(reviews.ownerId, local.ownerId), eq(reviews.id, result.reviewId)))
          .get(),
      );
    const before = await localRow();
    const hubState = await initializeServerState(f.hubDir);
    f.cleanup.push(() => hubState.db.close());
    const hubDevices = () =>
      hubState.db.read((q) => q.select().from(devices).where(eq(devices.ownerId, hubState.ownerId)));
    const devicesBefore = await hubDevices();
    const fetcher = globalThis.fetch;
    const requests = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const response = await fetcher(input, init);
      if (!feature && String(input) === `${f.hub.url}/api/v1/capabilities`) {
        const capabilities = Capabilities.parse(await response.json());
        return Response.json({
          ...capabilities,
          features: capabilities.features.filter((name) => name !== REVIEW_BIN_FEATURE),
        });
      }
      return response;
    });
    const attached = await f.command(["attach", f.pairing.url]);
    if (!feature && binned) {
      expect(attached).toMatchObject({
        code: 1,
        stdout: [],
        text: `recense: the server at ${f.hub.url} has no bin yet. Update recense there, or restore or delete the reviews in this machine's bin first.\n`,
      });
      expect(requests.mock.calls.map(([input]) => String(input))).toEqual([`${f.hub.url}/api/v1/capabilities`]);
      expect(await localRow()).toEqual(before);
      expect(await hubDevices()).toEqual(devicesBefore);
      for (const name of ["hub.token", "attach.json", "attach.pending"])
        await expect(stat(join(f.stateDir, name))).rejects.toMatchObject({ code: "ENOENT" });
      return;
    }
    expect(attached.code, attached.text).toBe(0);
    expect(attached.text).toContain("copied 1 reviews, skipped 0.");
    const copied = await hubState.db.read((q) =>
      q
        .select()
        .from(reviews)
        .where(and(eq(reviews.ownerId, hubState.ownerId), eq(reviews.id, result.reviewId)))
        .get(),
    );
    expect(copied?.binnedAt).toBe(before?.binnedAt);
    expect((await listBin(hubState.ownerId, hubState.db)).items.map((item) => item.id)).toEqual(
      binned ? [result.reviewId] : [],
    );
    expect((await localRow())?.movedToUrl).toBe(`${f.hub.url}/r/${result.reviewId}`);
    expect(await listBin(local.ownerId, local.db)).toMatchObject({ items: [], total: 0, more: false });
  });

  test.each(["during registration", "another origin"])(
    "attach to a hub without a bin leaves a review binned %s local",
    async (when) => {
      const f = await fixture();
      const { result } = await f.publish();
      const local = await f.reviewer();
      if (when === "another origin") {
        const originId = randomUUID();
        await local.db.transaction(async (q) => {
          await q.insert(instances).values({ id: originId, name: "Another machine" });
          await q
            .update(reviews)
            .set({ originInstanceId: originId })
            .where(and(eq(reviews.ownerId, local.ownerId), eq(reviews.id, result.reviewId)));
        });
        expect((await local.request(`/reviews/${result.reviewId}/bin`, {})).status).toBe(204);
      }
      const fetcher = globalThis.fetch;
      const requests = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const response = await fetcher(input, init);
        if (String(input) === `${f.hub.url}/api/v1/capabilities`) {
          const capabilities = Capabilities.parse(await response.json());
          return Response.json({
            ...capabilities,
            features: capabilities.features.filter((name) => name !== REVIEW_BIN_FEATURE),
          });
        }
        if (when === "during registration" && String(input) === `${f.hub.url}/api/v1/machines`)
          expect((await local.request(`/reviews/${result.reviewId}/bin`, {})).status).toBe(204);
        return response;
      });
      const attached = await f.command(["attach", f.pairing.url]);
      expect(attached.code, attached.text).toBe(0);
      expect(attached.text).toContain(`copied 0 reviews, skipped ${when === "during registration" ? 1 : 0}.`);
      expect(requests.mock.calls.some(([input]) => String(input) === `${f.hub.url}/api/v1/machines`)).toBe(true);
      expect(requests.mock.calls.some(([input]) => String(input) === `${f.hub.url}/api/v1/import`)).toBe(false);
      expect(
        await local.db.read((q) =>
          q
            .select()
            .from(reviews)
            .where(and(eq(reviews.ownerId, local.ownerId), eq(reviews.id, result.reviewId)))
            .get(),
        ),
      ).toMatchObject({ movedToUrl: null, binnedAt: expect.any(Number) });
      expect((await listBin(local.ownerId, local.db)).items.map((item) => item.id)).toEqual([result.reviewId]);
      const hubState = await initializeServerState(f.hubDir);
      f.cleanup.push(() => hubState.db.close());
      expect(
        await hubState.db.read((q) =>
          q
            .select()
            .from(reviews)
            .where(and(eq(reviews.ownerId, hubState.ownerId), eq(reviews.id, result.reviewId)))
            .get(),
        ),
      ).toBeUndefined();
    },
  );

  test.each(["detach", "attach"])("%s recovers a crash after saving the hub token", async (command) => {
    const f = await fixture();
    expect((await f.command(["attach", f.pairing.url])).code).toBe(0);
    await expect(stat(join(f.stateDir, "attach.pending"))).rejects.toMatchObject({ code: "ENOENT" });
    const target = await resolveTarget(f.stateDir);
    const token = await readFile(join(f.stateDir, "hub.token"), "utf8");
    await rm(join(f.stateDir, "attach.json"));
    writeSecretFile(join(f.stateDir, "attach.pending"), JSON.stringify({ hubUrl: f.hub.url }));
    const nextPairing = PairingCreated.parse(
      await apiRequest(f.hubDir, await localTarget(f.hubDir, f.hub.url, "admin"), "/pairings", {
        method: "POST",
        body: { purpose: "machine" },
      }),
    );
    const requests = vi.spyOn(globalThis, "fetch");
    const out = await f.command(command === "attach" ? [command, nextPairing.url] : [command]);
    expect(out.code).toBe(0);
    expect(out.text).toBe(
      `recense: removed an unfinished attachment to ${f.hub.url}; the hub revoked this machine.\n` +
        (command === "attach"
          ? "recense: attached to " +
            JSON.parse(await readFile(join(f.stateDir, "attach.json"), "utf8")).hubName +
            "; copied 0 reviews, skipped 0.\n"
          : ""),
    );
    const deleted = requests.mock.calls.filter(([, init]) => init?.method === "DELETE");
    expect(deleted).toHaveLength(1);
    expect(String(deleted[0]?.[0])).toBe(`${f.hub.url}/api/v1/machines/self`);
    expect(new Headers(deleted[0]?.[1]?.headers).get("Authorization")).toBe(`Bearer ${token}`);
    expect(out.text).not.toContain(token);
    await expect(apiRequest(f.stateDir, target, "/machines/self", { method: "DELETE" })).rejects.toThrow(
      "rejected this machine's credential",
    );
    await expect(stat(join(f.stateDir, "attach.pending"))).rejects.toMatchObject({ code: "ENOENT" });
    if (command === "detach")
      for (const name of ["hub.token", "attach.json"])
        await expect(stat(join(f.stateDir, name))).rejects.toMatchObject({ code: "ENOENT" });
    else expect(await readFile(join(f.stateDir, "hub.token"), "utf8")).not.toBe(token);
  });

  test("detach recovers an unfinished attachment when its hub is down", async () => {
    const f = await fixture();
    expect((await f.command(["attach", f.pairing.url])).code).toBe(0);
    await rm(join(f.stateDir, "attach.json"));
    writeSecretFile(join(f.stateDir, "attach.pending"), JSON.stringify({ hubUrl: f.hub.url }));
    await f.hub.close();
    expect(await f.command(["detach"])).toMatchObject({
      code: 0,
      text: `recense: removed an unfinished attachment to ${f.hub.url}. The hub did not confirm the revocation; revoke this machine in its devices.\n`,
    });
    for (const name of ["hub.token", "attach.json", "attach.pending"])
      await expect(stat(join(f.stateDir, name))).rejects.toMatchObject({ code: "ENOENT" });
  });

  test.each([true, false])(
    "a signal after registration revokes its token or names it (hub available %s)",
    async (available) => {
      const f = await fixture();
      const fetcher = globalThis.fetch;
      let token = "";
      const revocations: { url: string; authorization: string | null; aborted: boolean }[] = [];
      const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        if (init?.method === "DELETE")
          revocations.push({
            url: String(input),
            authorization: new Headers(init.headers).get("Authorization"),
            aborted: Boolean(init.signal?.aborted),
          });
        const response = await fetcher(input, init);
        if (String(input).endsWith("/machines") && response.status === 201) {
          token = ((await response.clone().json()) as { token: string }).token;
          if (!available) await f.hub.close();
          process.emit("SIGTERM");
        }
        return response;
      });
      const out = await f.command(["attach", f.pairing.url]);
      expect(out).toMatchObject({
        code: 143,
        text: available
          ? ""
          : "recense: the hub registered this machine before recense stopped. Revoke this machine in the hub's devices.\n",
        stdout: [],
      });
      expect(token).toMatch(/^em_[A-Za-z0-9_-]{43}$/);
      expect(out.text).not.toContain(token);
      expect(revocations).toEqual([
        { url: `${f.hub.url}/api/v1/machines/self`, authorization: `Bearer ${token}`, aborted: false },
      ]);
      transport.mockRestore();
      if (available)
        await expect(
          apiRequest(f.stateDir, { via: "hub", url: f.hub.url, token }, "/machines/self", { method: "DELETE" }),
        ).rejects.toThrow("rejected this machine's credential");
      for (const name of ["hub.token", "attach.json", "attach.pending"])
        await expect(stat(join(f.stateDir, name))).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  // HTTP runs two real servers through copying two reviews, reconciliation, publishing and detaching.
  test(
    "attach copies whole reviews once, preserves ids, publishes and opens on the hub, then detaches",
    async () => {
      const f = await fixture();
      const first = await f.publish("first");
      const second = await f.publish("second");
      const local = await feedback(f, first.result.reviewId);
      await feedback(f, second.result.reviewId);
      const before = await local.db.read(async (q) => ({
        threads: await q.select().from(threads).where(eq(threads.ownerId, local.ownerId)),
        comments: await q.select().from(comments).where(eq(comments.ownerId, local.ownerId)),
        sends: await q.select().from(sends).where(eq(sends.ownerId, local.ownerId)),
      }));
      const attached = await f.command(["attach", f.pairing.url]);
      expect(attached.code).toBe(0);
      expect(attached.text).toContain("copied 2 reviews, skipped 0.");
      const token = await readFile(join(f.stateDir, "hub.token"), "utf8");
      for (const name of ["hub.token", "attach.json"])
        expect((await stat(join(f.stateDir, name))).mode & 0o777).toBe(0o600);
      expect(attached.text + attached.stdout.join("")).not.toContain(token.trim());
      // Simulate a prior response loss: the hub has this id, but its local mark was cleared.
      await local.db.query((q) =>
        q
          .update(reviews)
          .set({ movedToUrl: null })
          .where(and(eq(reviews.ownerId, local.ownerId), eq(reviews.id, first.result.reviewId))),
      );
      const repeat = await f.command(["attach", f.pairing.url]);
      expect(repeat.code).toBe(0);
      expect(repeat.text).toContain("copied 0 reviews, skipped 2.");
      expect(await readFile(join(f.stateDir, "hub.token"), "utf8")).toBe(token);
      // The hub is already initialized; these assertions only need a connection to read it.
      const hubDb = openDb(join(f.hubDir, "recense.db"));
      f.cleanup.push(() => hubDb.close());
      const hubOwner = await hubDb.read((q) => q.select({ id: owners.id }).from(owners).get());
      if (!hubOwner) throw new Error("Missing hub owner");
      for (const [table, rows] of [
        [threads, before.threads],
        [comments, before.comments],
        [sends, before.sends],
      ] as const) {
        const copied = await hubDb.read((q) =>
          q.select({ id: table.id }).from(table).where(eq(table.ownerId, hubOwner.id)),
        );
        expect(copied.map((r) => r.id).sort()).toEqual(rows.map((r) => r.id).sort());
      }
      writeSecretFile(join(f.configDir, "config.json"), JSON.stringify({ docRoots: [f.source], openBrowser: true }));
      const open = f.output();
      open.io.openUrl = vi.fn().mockResolvedValue(true);
      expect(await run([], open.io)).toBe(0);
      expect(open.io.openUrl).toHaveBeenCalledWith(f.hub.url);
      const headless = f.output();
      headless.io.openUrl = vi.fn().mockResolvedValue(false);
      expect(await run([], headless.io)).toBe(0);
      expect(headless.stdout.join("")).toBe(`${f.hub.url}\n`);
      const pub = await f.command(["publish", "--manifest", f.manifest, "--review", first.result.reviewId]);
      expect(pub.code, pub.text).toBe(0);
      expect(PublishResponse.parse(JSON.parse(pub.stdout.join("")))).toMatchObject({
        reviewId: first.result.reviewId,
        revision: 2,
        url: `${f.hub.url}/r/${first.result.reviewId}`,
      });
      const fresh = await f.publish("fresh");
      expect(fresh.result.url).toBe(`${f.hub.url}/r/${fresh.result.reviewId}`);
      const origin = await hubDb.read((q) =>
        q
          .select()
          .from(reviews)
          .where(and(eq(reviews.ownerId, hubOwner.id), eq(reviews.id, fresh.result.reviewId)))
          .get(),
      );
      expect(origin?.originInstanceId).toBe(local.instance.id);
      const target = await resolveTarget(f.stateDir);
      expect((await f.command(["detach"])).code).toBe(0);
      await expect(
        apiRequest(f.stateDir, target, `/reviews/${first.result.reviewId}/take`, {
          method: "POST",
          body: { waitSeconds: 0 },
        }),
      ).rejects.toThrow("rejected this machine's credential");
      const moved = await f.command(["publish", "--manifest", f.manifest, "--review", first.result.reviewId]);
      expect(moved.code).toBe(1);
      expect(moved.text).toBe(
        `recense: This review moved to ${f.hub.url}. Attach again, or pass --key for a new review.\n`,
      );
      await f.laptop.close();
      const directMoved = await f.command(["publish", "--manifest", f.manifest, "--key", "first"]);
      expect(directMoved.text).toBe(
        `recense: This review moved to ${f.hub.url}. Attach again, or pass --key for a new review.\n`,
      );
      for (const args of [
        ["feedback", first.result.reviewId],
        ["wait", first.result.reviewId],
        ["reply", before.comments[0]?.id ?? "", "--status", "fixed", "--body", "Synthetic reply"],
      ]) {
        const out = await f.command(args);
        expect(out.code).toBe(1);
        expect(out.text).toBe(`recense: This review moved to ${f.hub.url}. Attach again.\n`);
      }
    },
    mode === "HTTP" ? 30000 : undefined,
  );

  test("expired leases copy with feedback available; live unconfirmed leases remain local", async () => {
    const f = await fixture();
    const expired = await f.publish("expired");
    const live = await f.publish("live");
    const local = await feedback(f, expired.result.reviewId);
    await feedback(f, live.result.reviewId);
    const target = await localTarget(f.stateDir, f.laptop.url);
    for (const reviewId of [expired.result.reviewId, live.result.reviewId])
      await apiRequest(f.stateDir, target, `/reviews/${reviewId}/take`, { method: "POST", body: { waitSeconds: 0 } });
    await local.db.query((q) =>
      q
        .update(deliveries)
        .set({ leaseUntil: 1 })
        .where(and(eq(deliveries.ownerId, local.ownerId), eq(deliveries.reviewId, expired.result.reviewId))),
    );
    // Fix the clock relative to leases, without timing assertions.
    const lease = await local.db.read((q) =>
      q
        .select()
        .from(deliveries)
        .where(and(eq(deliveries.ownerId, local.ownerId), eq(deliveries.reviewId, live.result.reviewId)))
        .get(),
    );
    if (!lease) throw new Error("Missing lease");
    vi.spyOn(Date, "now").mockReturnValue(lease.leaseUntil - 60_000);
    const out = await f.command(["attach", f.pairing.url]);
    expect(out.code).toBe(1);
    expect(out.text).toContain(
      `review ${live.result.reviewId} has a running wait; run recense attach again when it ends.`,
    );
    const got = await f.command(["wait", expired.result.reviewId]);
    expect(got.code).toBe(0);
    expect(JSON.parse(got.stdout.join(""))).toMatchObject({ kind: "go", comments: [{ body: "Synthetic feedback" }] });
    expect(
      await local.db.read((q) =>
        q
          .select()
          .from(reviews)
          .where(and(eq(reviews.ownerId, local.ownerId), eq(reviews.id, live.result.reviewId)))
          .get(),
      ),
    ).toMatchObject({ movedToUrl: null });
  });

  test("a confirmed delivery with a future lease copies and is not offered again", async () => {
    const f = await fixture();
    const review = await f.publish();
    const local = await feedback(f, review.result.reviewId);
    expect((await f.command(["feedback", review.result.reviewId])).code).toBe(0);
    const delivery = await local.db.read((q) =>
      q
        .select()
        .from(deliveries)
        .where(and(eq(deliveries.ownerId, local.ownerId), eq(deliveries.reviewId, review.result.reviewId)))
        .get(),
    );
    if (!delivery) throw new Error("Missing confirmed delivery");
    expect(delivery.confirmedAt).not.toBeNull();
    vi.spyOn(Date, "now").mockReturnValue(delivery.leaseUntil - 60000);
    // Keep import's default executor wiring covered by a real worker on both transports.
    vi.mocked(executors.workerExecutor).mockRestore();
    const worker = vi.spyOn(executors, "workerExecutor");
    expect((await f.command(["attach", f.pairing.url])).code).toBe(0);
    expect(worker).toHaveBeenCalled();
    const after = await f.command(["feedback", review.result.reviewId]);
    expect(after.code).toBe(0);
    expect(JSON.parse(after.stdout.join(""))).toMatchObject({ kind: "pending" });
  });

  test("a pre-existing mark with no hub row resumes import, uploads missing blobs and preserves ids", async () => {
    const f = await fixture();
    const review = await f.publish();
    const local = await feedback(f, review.result.reviewId);
    await local.db.query((q) =>
      q
        .update(reviews)
        .set({ movedToUrl: `${f.hub.url}/r/${review.result.reviewId}` })
        .where(and(eq(reviews.ownerId, local.ownerId), eq(reviews.id, review.result.reviewId))),
    );
    const fetcher = vi.spyOn(globalThis, "fetch");
    const out = await f.command(["attach", f.pairing.url]);
    expect(out.code, out.text).toBe(0);
    expect(out.text).toContain("copied 1 reviews, skipped 0.");
    const paths = fetcher.mock.calls.map((call) => new URL(String(call[0])).pathname);
    expect(paths.indexOf("/api/v1/import")).toBeLessThan(paths.findIndex((path) => path.includes("/blobs/")));
    const got = await f.command(["feedback", review.result.reviewId]);
    expect(got.code).toBe(0);
    expect(JSON.parse(got.stdout.join(""))).toMatchObject({
      reviewId: review.result.reviewId,
      kind: "go",
      comments: [{ body: "Synthetic feedback" }],
    });
    fetcher.mockClear();
    const repeated = await f.command(["attach", f.pairing.url]);
    expect(repeated.code).toBe(0);
    expect(repeated.text).toContain("copied 0 reviews, skipped 1.");
    expect(fetcher.mock.calls.some((call) => String(call[0]).includes("/blobs/"))).toBe(false);
  });

  test("lost responses after hub commitment keep local delivery closed until a later attach confirms", async () => {
    const f = await fixture();
    const review = await f.publish();
    const local = await feedback(f, review.result.reviewId);
    const fetcher = globalThis.fetch;
    const bodies: unknown[] = [];
    const lost = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const response = await fetcher(input, init);
      if (String(input).endsWith("/import")) {
        bodies.push(init?.body);
        expect([200, 201]).toContain(response.status);
        throw new TypeError("Synthetic response lost after commit");
      }
      return response;
    });
    const out = await f.command(["attach", f.pairing.url]);
    expect(out.code).toBe(1);
    expect(out.text).toContain(`recense: could not confirm the copy of review ${review.result.reviewId}:`);
    expect(out.text).toContain("Run recense attach again.");
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toBe(bodies[1]);
    await expect(takeDirect(f.stateDir, review.result.reviewId, 0)).rejects.toMatchObject({ code: "review_moved" });
    expect(
      await local.db.read((q) =>
        q
          .select()
          .from(reviews)
          .where(and(eq(reviews.ownerId, local.ownerId), eq(reviews.id, review.result.reviewId)))
          .get(),
      ),
    ).toMatchObject({ movedToUrl: `${f.hub.url}/r/${review.result.reviewId}` });
    lost.mockRestore();
    const resumed = await f.command(["attach", f.pairing.url]);
    expect(resumed.code).toBe(0);
    expect(resumed.text).toContain("copied 0 reviews, skipped 1.");
  });

  test.each(["network", "gateway 504"])(
    "an un-aborted import with a lost %s answer and six busy retries cannot deliver twice",
    async (failure) => {
      const f = await fixture();
      const review = await f.publish();
      const id = review.result.reviewId;
      const local = await feedback(f, id);
      const originalSend = await local.db.read((q) =>
        q
          .select()
          .from(sends)
          .where(and(eq(sends.ownerId, local.ownerId), eq(sends.reviewId, id)))
          .get(),
      );
      const entered = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const render = rendering.renderRevision;
      vi.spyOn(rendering, "renderRevision").mockImplementationOnce(async (...args) => {
        entered.resolve();
        await resume.promise;
        return render(...args);
      });
      const delay = vi.spyOn(pauses, "pause").mockResolvedValue();
      const fetcher = globalThis.fetch;
      let pending: Promise<Response> | undefined;
      const statuses: number[] = [];
      const bodies: unknown[] = [];
      const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        if (!String(input).endsWith("/import")) return fetcher(input, init);
        bodies.push(init?.body);
        if (!pending) {
          // A proxy loses the answer but leaves the hub's request alive during rendering.
          pending = fetcher(input, { ...init, signal: undefined });
          await entered.promise;
          if (failure === "network") throw new TypeError("Synthetic connection lost after sending");
          return new Response("Synthetic gateway timeout", { status: 504 });
        }
        const response = await fetcher(input, init);
        statuses.push(response.status);
        expect(await response.clone().json()).toMatchObject({ error: { code: "rate_limited" } });
        return response;
      });
      onTestFinished(async () => {
        resume.resolve();
        transport.mockRestore();
        await pending;
      });
      try {
        const out = await f.command(["attach", f.pairing.url]);
        expect(out.code).toBe(1);
        expect(out.text).toContain(`could not confirm the copy of review ${id}:`);
        expect(out.text).toContain("Run recense attach again.");
        expect(statuses).toEqual(Array(6).fill(429));
        expect(delay).toHaveBeenCalledTimes(5);
        expect(new Set(bodies).size).toBe(1);
        await expect(takeDirect(f.stateDir, id, 0)).rejects.toMatchObject({ code: "review_moved" });
        expect(
          await local.db.read((q) =>
            q
              .select()
              .from(deliveries)
              .where(and(eq(deliveries.ownerId, local.ownerId), eq(deliveries.reviewId, id))),
          ),
        ).toEqual([]);
      } finally {
        resume.resolve();
        transport.mockRestore();
        if (pending) expect((await pending).status).toBe(201);
      }
      const target = await resolveTarget(f.stateDir);
      const taken = WaitResult.parse(
        await apiRequest(f.stateDir, target, `/reviews/${id}/take`, {
          method: "POST",
          body: { waitSeconds: 0 },
        }),
      );
      expect(taken.kind).toBe("go");
      if (taken.kind === "pending") throw new Error("Missing hub delivery");
      await apiRequest(f.stateDir, target, `/deliveries/${taken.deliveryId}/confirm`, { method: "POST" });
      const hubState = await initializeServerState(f.hubDir);
      f.cleanup.push(() => hubState.db.close());
      expect(
        await hubState.db.read((q) =>
          q
            .select()
            .from(sends)
            .where(and(eq(sends.ownerId, hubState.ownerId), eq(sends.id, originalSend?.id ?? "")))
            .get(),
        ),
      ).toMatchObject({ id: originalSend?.id, deliveryId: taken.deliveryId });
      expect(
        await hubState.db.read((q) =>
          q
            .select()
            .from(deliveries)
            .where(and(eq(deliveries.ownerId, hubState.ownerId), eq(deliveries.id, taken.deliveryId)))
            .get(),
        ),
      ).toMatchObject({ confirmedAt: expect.any(Number) });
      await expect(takeDirect(f.stateDir, id, 0)).rejects.toMatchObject({ code: "review_moved" });
      const resumed = await f.command(["attach", f.pairing.url]);
      expect(resumed.code).toBe(0);
      expect(resumed.text).toContain("copied 0 reviews, skipped 1.");
    },
  );

  test("publishing by key during copy addresses the original id until import commits", async () => {
    const f = await fixture();
    const review = await f.publish("copying");
    const local = await feedback(f, review.result.reviewId);
    await local.db.query((q) =>
      q
        .update(reviews)
        .set({ movedToUrl: `${f.hub.url}/r/${review.result.reviewId}` })
        .where(and(eq(reviews.ownerId, local.ownerId), eq(reviews.id, review.result.reviewId))),
    );
    const fetcher = globalThis.fetch;
    let publishing: Awaited<ReturnType<typeof f.command>> | undefined;
    const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).endsWith("/import") && !publishing) {
        publishing = await f.command(["publish", "--manifest", f.manifest, "--key", "copying"]);
        expect(publishing.code).toBe(1);
        expect(publishing.text).toBe("recense: unknown_review\n");
      }
      return fetcher(input, init);
    });
    const copied = await f.command(["attach", f.pairing.url]);
    expect(copied.code, copied.text).toBe(0);
    const requests = transport.mock.calls.filter(([url]) => String(url).endsWith("/publish"));
    expect(requests).toHaveLength(1);
    expect(JSON.parse(String(requests[0]?.[1]?.body))).toMatchObject({ reviewId: review.result.reviewId });
    const after = await f.publish("copying");
    expect(after.result).toMatchObject({ reviewId: review.result.reviewId, revision: 2 });
  });

  test("a resend with a missing local blob releases the mark instead of stranding the Send on every attach", async () => {
    const f = await fixture();
    const review = await f.publish();
    const id = review.result.reviewId;
    const local = await feedback(f, id);
    await local.db.query((q) =>
      q
        .update(reviews)
        .set({ movedToUrl: `${f.hub.url}/r/${id}` })
        .where(and(eq(reviews.ownerId, local.ownerId), eq(reviews.id, id))),
    );
    const hubState = await initializeServerState(f.hubDir);
    f.cleanup.push(() => hubState.db.close());
    const fetcher = globalThis.fetch;
    const imports: number[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const response = await fetcher(input, init);
      if (String(input).endsWith("/import")) {
        imports.push(response.status);
        expect(await response.clone().json()).toMatchObject({ error: { code: "blob_missing" } });
      }
      return response;
    });
    const missing = vi.spyOn(BlobStore.prototype, "get").mockResolvedValue(null);
    for (let attempt = 0; attempt < 3; attempt++) {
      const out = await f.command(["attach", f.pairing.url]);
      expect(out.code).toBe(1);
      expect(out.text).toContain(`could not copy review ${id}: A required blob is missing.`);
      expect(
        await local.db.read((q) =>
          q
            .select()
            .from(reviews)
            .where(and(eq(reviews.ownerId, local.ownerId), eq(reviews.id, id)))
            .get(),
        ),
      ).toMatchObject({ movedToUrl: null });
      expect(
        await hubState.db.read((q) => q.select().from(reviews).where(eq(reviews.ownerId, hubState.ownerId))),
      ).toEqual([]);
    }
    expect(imports).toEqual([400]);
    missing.mockRestore();
    const taken = await takeDirect(f.stateDir, id, 0);
    expect(taken.kind).toBe("go");
    if (taken.kind === "pending") throw new Error("Missing local delivery");
    await confirmDirect(f.stateDir, taken.deliveryId);
    expect(await takeDirect(f.stateDir, id, 0)).toMatchObject({ kind: "pending" });
  });

  test("a concurrent attach cannot clear the paused import's mark or deliver its Send locally", async () => {
    const f = await fixture();
    const review = await f.publish();
    const id = review.result.reviewId;
    await feedback(f, id);
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const render = rendering.renderRevision;
    vi.spyOn(rendering, "renderRevision").mockImplementationOnce(async (...args) => {
      entered.resolve();
      await resume.promise;
      return render(...args);
    });
    vi.spyOn(pauses, "pause").mockResolvedValue();
    const fetcher = vi.spyOn(globalThis, "fetch");
    const first = f.command(["attach", f.pairing.url]);
    onTestFinished(async () => {
      resume.resolve();
      await first;
    });
    await entered.promise;
    try {
      fetcher.mockClear();
      const second = await f.command(["attach", f.pairing.url]);
      expect(second).toMatchObject({
        code: 1,
        text: "recense: another recense attach is running. Nothing was changed.\n",
      });
      expect(fetcher).not.toHaveBeenCalled();
      expect((await stat(join(f.stateDir, "attach.lock"))).mode & 0o777).toBe(0o600);
      await expect(takeDirect(f.stateDir, id, 0)).rejects.toMatchObject({ code: "review_moved" });
    } finally {
      resume.resolve();
      expect((await first).code).toBe(0);
    }
    lockAttach(f.stateDir)();
    expect((await stat(join(f.stateDir, "attach.lock"))).mode & 0o777).toBe(0o600);
    await expect(takeDirect(f.stateDir, id, 0)).rejects.toMatchObject({ code: "review_moved" });
    const out = await f.command(["feedback", id]);
    expect(out.code).toBe(0);
    expect(JSON.parse(out.stdout.join(""))).toMatchObject({ kind: "go", reviewId: id });
    const again = await f.command(["feedback", id]);
    expect(JSON.parse(again.stdout.join(""))).toMatchObject({ kind: "pending" });
  });

  test("machine scope isolates the hub's reviews and its inbox identifies the laptop", async () => {
    const f = await fixture();
    const out = f.output();
    // Keep server publish's default executor wiring covered by a real worker too.
    vi.mocked(executors.workerExecutor).mockRestore();
    const worker = vi.spyOn(executors, "workerExecutor");
    await publishCommand(f.hubDir, f.hubConfigDir, ["--manifest", f.manifest, "--key", "hub-review"], out.io, f.source);
    expect(worker).toHaveBeenCalled();
    workInThread(executors);
    const hubReview = PublishResponse.parse(JSON.parse(out.stdout.join("")));
    expect((await f.command(["attach", f.pairing.url])).code).toBe(0);
    const target = await resolveTarget(f.stateDir);
    await expect(
      apiRequest(f.stateDir, target, `/reviews/${hubReview.reviewId}/take`, {
        method: "POST",
        body: { waitSeconds: 0 },
      }),
    ).rejects.toMatchObject({ code: "unknown_review" });
    const local = await f.publish("laptop-review");
    const headers = await hubReviewerHeaders(f);
    const response = await fetch(`${f.hub.url}/api/v1/reviews`, { headers });
    expect(response.status).toBe(200);
    const inbox = InboxList.parse(await response.json());
    const instance = JSON.parse(await readFile(join(f.stateDir, "instance.json"), "utf8"));
    expect(inbox.items.find((r) => r.id === local.result.reviewId)?.origin).toEqual(instance);
  });

  test.each([true, false])(
    "attach gates diff image rows and image-only uploads (hub supports images: %s)",
    async (supported) => {
      const f = await fixture();
      const local = await f.reviewer();
      const png = Buffer.from("89504e470d0a1a0a0001", "hex");
      const blob = await local.blobs.put(local.ownerId, png, "application/octet-stream");
      const shared = await local.blobs.put(
        local.ownerId,
        Buffer.concat([png, Buffer.from("shared")]),
        "application/octet-stream",
      );
      await apiRequest(f.stateDir, await localTarget(f.stateDir, f.laptop.url), "/publish", {
        method: "POST",
        body: {
          reviewKey: "c".repeat(64),
          repo: null,
          branch: null,
          title: "Synthetic image",
          base: null,
          head: null,
          topics: [],
          writeup: { overview: "Image", tldr: "", decisions: null, topics: {} },
          files: [
            {
              role: "diff",
              path: "icon.png",
              status: "modified",
              oldPath: null,
              oldBlob: null,
              newBlob: null,
              flag: "binary",
              image: { old: { blob: shared }, new: { blob } },
            },
            { path: "shared.png", role: "asset", oldPath: null, oldBlob: null, newBlob: shared, flag: null },
          ],
        },
      });
      const fetcher = globalThis.fetch;
      const requests = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const response = await fetcher(input, init);
        if (!supported && String(input) === `${f.hub.url}/api/v1/capabilities`) {
          const caps = Capabilities.parse(await response.json());
          return Response.json({ ...caps, features: caps.features.filter((name) => name !== DIFF_IMAGES_FEATURE) });
        }
        return response;
      });
      const out = await f.command(["attach", f.pairing.url]);
      expect(out.code, out.text).toBe(0);
      const sent = requests.mock.calls.find(([url]) => String(url) === `${f.hub.url}/api/v1/import`);
      const bundle = JSON.parse(String(sent?.[1]?.body));
      if (supported)
        expect(bundle.diffImages).toEqual(
          expect.arrayContaining([
            { fileId: expect.any(String), side: "new", blob, flag: null },
            { fileId: expect.any(String), side: "old", blob: shared, flag: null },
          ]),
        );
      else expect(bundle).not.toHaveProperty("diffImages");
      expect(
        requests.mock.calls.some(
          ([url, init]) => String(url) === `${f.hub.url}/api/v1/blobs/${shared}` && init?.method === "PUT",
        ),
      ).toBe(true);
      expect(
        requests.mock.calls.some(
          ([url, init]) => String(url) === `${f.hub.url}/api/v1/blobs/${blob}` && init?.method === "PUT",
        ),
      ).toBe(supported);
      const hub = await initializeServerState(f.hubDir);
      f.cleanup.push(() => hub.db.close());
      expect(
        await hub.db.read((q) => q.select().from(diffImages).where(eq(diffImages.ownerId, hub.ownerId))),
      ).toHaveLength(supported ? 2 : 0);
      expect(await hub.blobs.hasWhole(hub.ownerId, blob)).toBe(supported);
    },
  );

  test("attach copies a flagged line thread only when the hub supports its shown text side", async () => {
    const f = await fixture();
    const local = await f.reviewer();
    const target = await localTarget(f.stateDir, f.laptop.url);
    const line = "unique new text";
    const text = await local.blobs.put(local.ownerId, Buffer.from(`${line}\n`), "text/plain");
    const file = {
      path: "mixed.dat",
      role: "diff",
      status: "modified",
      oldPath: null,
      flag: "binary",
      oldHash: "b".repeat(64),
      oldBlob: null,
      newBlob: text,
    };
    const body = {
      reviewKey: "a".repeat(64),
      repo: null,
      branch: null,
      base: null,
      head: null,
      title: "Mixed file",
      topics: [],
      writeup: { overview: "Mixed file", tldr: "", decisions: null, topics: {} },
    };
    const { reviewId } = PublishResponse.parse(
      await apiRequest(f.stateDir, target, "/publish", {
        method: "POST",
        body: { ...body, files: [file] },
      }),
    );
    const location = { kind: "lines", path: file.path, side: "new", start: 1, end: 1 } as const;
    await feedback(f, reviewId, { ...location, lines: [line], before: [], after: [] });
    // The shown side is present only in the first revision.
    await apiRequest(f.stateDir, target, "/publish", { method: "POST", body: { ...body, reviewId, files: [] } });
    const ordinary = await f.publish("ordinary");
    const fetcher = globalThis.fetch;
    const olderHub = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const response = await fetcher(input, init);
      if (String(input) !== `${f.hub.url}/api/v1/capabilities`) return response;
      const caps = Capabilities.parse(await response.json());
      return Response.json({ ...caps, features: caps.features.filter((name) => name !== FLAGGED_TEXT_SIDE_FEATURE) });
    });
    const first = await f.command(["attach", f.pairing.url]);
    expect(first.code, first.text).toBe(1);
    expect(first.stderr).toContain(`recense: could not copy review ${reviewId}: Update the hub and retry.\n`);
    const imports = olderHub.mock.calls.filter(([url]) => String(url) === `${f.hub.url}/api/v1/import`);
    expect(imports.map(([, init]) => JSON.parse(String(init?.body)).review.id)).toEqual([ordinary.result.reviewId]);
    expect(olderHub.mock.calls.some(([url]) => String(url).endsWith(`/blobs/${text}`))).toBe(false);
    olderHub.mockRestore();

    const second = await f.command(["attach", f.pairing.url]);
    expect(second.code, second.text).toBe(0);
    expect(second.text).toContain("copied 1 reviews, skipped 1.");
    const response = await fetch(`${f.hub.url}/api/v1/reviews/${reviewId}/revisions/1`, {
      headers: await hubReviewerHeaders(f),
    });
    expect(response.status).toBe(200);
    const imported = RevisionView.parse(await response.json());
    expect(imported.threads).toMatchObject([{ placement: { status: "placed", location } }]);
  });

  test("copy preserves HTML asset associations and ignores other origins", async () => {
    const f = await fixture();
    await writeFile(join(f.source, "one.html"), '<h1>Synthetic one</h1><img src="shared.svg">');
    await writeFile(join(f.source, "two.html"), '<h1>Synthetic two</h1><img src="shared.svg">');
    await writeFile(join(f.source, "shared.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const manifest = JSON.parse(await readFile(f.manifest, "utf8"));
    manifest.files.push({ path: "one.html", role: "doc" }, { path: "two.html", role: "doc" });
    await writeFile(f.manifest, JSON.stringify(manifest));
    const current = await f.publish("current");
    const earlier = await f.publish("earlier");
    const foreign = await f.publish("foreign");
    const state = await initializeServerState(f.stateDir, { tokens: false });
    f.cleanup.push(() => state.db.close());
    await state.db.transaction(
      async (q) => {
        for (const [id, wasSelf] of [
          [earlier.result.reviewId, true],
          [foreign.result.reviewId, false],
        ] as const) {
          const instanceId = randomUUID();
          await q.insert(instances).values({ id: instanceId, name: "Synthetic other", wasSelf });
          await q
            .update(reviews)
            .set({ originInstanceId: instanceId })
            .where(and(eq(reviews.ownerId, state.ownerId), eq(reviews.id, id)));
        }
      },
      { offThread: true },
    );
    const before = await state.db.read((q) => q.select().from(docAssets).where(eq(docAssets.ownerId, state.ownerId)));
    const out = await f.command(["attach", f.pairing.url]);
    expect(out.code, out.text).toBe(0);
    expect(out.text).toContain("copied 1 reviews, skipped 0.");
    const hubState = await initializeServerState(f.hubDir);
    f.cleanup.push(() => hubState.db.close());
    const copied = await hubState.db.read((q) =>
      q.select().from(docAssets).where(eq(docAssets.ownerId, hubState.ownerId)),
    );
    expect(copied.length).toBeGreaterThan(0);
    for (const row of copied) expect(before).toContainEqual({ ...row, ownerId: state.ownerId });
    expect(
      await hubState.db.read((q) =>
        q.select({ id: reviews.id }).from(reviews).where(eq(reviews.ownerId, hubState.ownerId)),
      ),
    ).toEqual([{ id: current.result.reviewId }]);
  });

  test("hub down never falls back and detach still removes attachment", async () => {
    const f = await fixture();
    const review = await f.publish();
    expect((await f.command(["attach", f.pairing.url])).code).toBe(0);
    await f.hub.close();
    await f.laptop.close();
    const before = await readFile(join(f.stateDir, "recense.db"));
    for (const args of [
      ["publish", "--manifest", f.manifest, "--review", review.result.reviewId],
      ["wait", review.result.reviewId],
      ["feedback", review.result.reviewId],
      ["reply", randomUUID(), "--status", "fixed", "--body", "Reply"],
      ["mcp"],
    ]) {
      const out = await f.command(args);
      expect(out.code).toBe(1);
      expect(out.stdout).toEqual([]);
      expect(out.text).toBe(
        `recense: cannot reach the hub at ${f.hub.url}: connection refused. Nothing was changed.\n`,
      );
    }
    expect((await readFile(join(f.stateDir, "recense.db"))).equals(before)).toBe(true);
    await expect(stat(join(f.stateDir, "server.json"))).rejects.toMatchObject({ code: "ENOENT" });
    const out = await f.command(["detach"]);
    expect(out.code).toBe(0);
    expect(out.text).toContain("The hub was not reached; revoke this machine in its devices.");
    for (const file of ["attach.json", "hub.token"])
      await expect(stat(join(f.stateDir, file))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

test.each([
  "not a url",
  `http://example.test/pair#emp_${"a".repeat(43)}`,
  `https://user@example.test/pair#emp_${"a".repeat(43)}`,
  `https://example.test/pair?x#emp_${"a".repeat(43)}`,
  `https://example.test/x/../pair#emp_${"a".repeat(43)}`,
])("invalid pairing link: %s", async (link) => {
  const f = await directFixture();
  const out = f.output();
  expect(await run(["attach", link], out.io)).toBe(2);
  expect(out.stderr.join("")).toBe("recense: Invalid pairing link.\n");
  for (const file of ["attach.json", "hub.token"])
    await expect(stat(join(f.stateDir, file))).rejects.toMatchObject({ code: "ENOENT" });
});
