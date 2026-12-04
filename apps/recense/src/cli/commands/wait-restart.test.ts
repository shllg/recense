import { randomUUID } from "node:crypto";
import { chmod, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { LEASE_SECONDS, MODE_LABELS, WaitResult } from "@recense/contract";
import { sql } from "drizzle-orm";
import { expect, onTestFinished, test, vi } from "vitest";
import { run } from "../../main.ts";
import { createToken } from "../../server/auth/tokens.ts";
import { mailboxFixture } from "../../server/mailbox/test-support.ts";
import * as executors from "../../server/publish/executor.ts";
import { writeSecretFile } from "../../state/files.ts";
import { workInThread } from "../../test/in-thread-worker.ts";
import { directFixture } from "../direct-test-support.ts";
import { sandboxHint } from "../http.ts";
import * as pauses from "../pause.ts";
import { resolveTarget } from "../target.ts";
import { commandFixture, provenTestServer } from "../test-support.ts";
import { LOCAL_GRACE_MS, takeFeedback } from "./wait.ts";

vi.mock("../pause.ts", async (original) => ({ ...(await original<typeof import("../pause.ts")>()) }));
vi.mock("../../server/publish/executor.ts", async (original) => ({
  ...(await original<typeof import("../../server/publish/executor.ts")>()),
}));

const reviewId = randomUUID();
const go: WaitResult = {
  kind: "go",
  reviewId,
  deliveryId: randomUUID(),
  revision: 1,
  sentOn: 1,
  mode: "explain",
  modeLabel: MODE_LABELS.explain,
  instructions: [],
  approvalSetAside: false,
  comments: [],
};
const hub = { via: "hub", url: "https://hub.example", token: `em_${"b".repeat(43)}` } as const;
const refused = () => new Error("refused", { cause: { code: "ECONNREFUSED" } });
const refusalLine = `recense: cannot reach the hub at ${hub.url}: connection refused. Nothing was changed.`;
function attach(dir: string) {
  writeSecretFile(
    join(dir, "attach.json"),
    JSON.stringify({ hubId: randomUUID(), hubUrl: hub.url, hubName: "Synthetic" }),
  );
  writeSecretFile(join(dir, "hub.token"), hub.token);
}

function clock(onPause?: (ms: number) => void | Promise<void>) {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  return vi.spyOn(pauses, "pause").mockImplementation(async (ms, signal) => {
    signal?.throwIfAborted();
    if (ms > 0) {
      now += ms;
      await onPause?.(ms);
    }
  });
}

async function mailboxServer() {
  const f = await commandFixture();
  const mailbox = await mailboxFixture();
  onTestFinished(() => mailbox.cleanup());
  const token = await createToken(mailbox.db, mailbox.ownerId, "agent", { instanceId: mailbox.instanceId });
  writeSecretFile(join(f.dir, "agent.token"), token.secret);
  // Let the mailbox answer pending immediately. The CLI's round pacing advances the test clock.
  const request = async (url: string | URL, init?: RequestInit) =>
    mailbox.app.request(String(url), {
      ...init,
      headers: { ...init?.headers, Host: "127.0.0.1:3636" },
      ...(String(url).endsWith("/take") && {
        body: JSON.stringify({ ...JSON.parse(String(init?.body)), waitSeconds: 0 }),
      }),
    });
  return { f, mailbox, request };
}

test("a local wait survives a dropped round and missing server record, prints the Send once and confirms", async () => {
  const { f, mailbox, request } = await mailboxServer();
  const record = join(f.dir, "server.json");
  const comment = await mailbox.thread();
  let takes = 0;
  let missing = false;
  let missingPauses = 0;
  clock(async (ms) => {
    mailbox.advance(ms);
    if (missing && ++missingPauses === 2) {
      provenTestServer(f.dir);
      missing = false;
      await mailbox.send();
    }
  });
  f.setResponse(async (url, init) => {
    if (String(url).endsWith("/take") && ++takes === 2) {
      await rm(record);
      missing = true;
      throw new Error("connection dropped");
    }
    return request(url, init);
  });
  expect(await run(["wait", mailbox.reviewId, "--timeout", "60"], f.io)).toBe(0);
  expect(takes).toBe(3);
  expect(missingPauses).toBe(2);
  expect(f.stdout).toHaveLength(1);
  const delivery = JSON.parse(f.stdout[0] ?? "");
  expect(delivery).toMatchObject({ kind: "go", comments: [{ id: comment.commentId }] });
  expect(f.fetcher.mock.calls.at(-1)?.[0].toString()).toMatch(`/deliveries/${delivery.deliveryId}/confirm`);
  expect(f.stderr).toEqual([]);
  mailbox.advance(LEASE_SECONDS * 1000 + 1);
  expect((await mailbox.take()).kind).toBe("pending");
});

test.each(["dropped hub", "refused hub", "refused local"])("%s take retries and returns go", async (failure) => {
  const f = await commandFixture();
  const target = failure === "refused local" ? await resolveTarget(f.dir) : hub;
  clock();
  const take = vi
    .fn()
    .mockRejectedValueOnce(failure === "dropped hub" ? new Error("dropped") : refused())
    .mockResolvedValueOnce(Response.json(go));
  f.setResponse(take);
  expect(await takeFeedback(f.dir, target, reviewId, 10)).toEqual({ result: go, target });
  expect(take).toHaveBeenCalledTimes(2);
});

test("a local restart on a different port sends the next take and confirm to the newly proven URL", async () => {
  const f = await commandFixture();
  const record = join(f.dir, "server.json");
  const original = JSON.parse(await readFile(record, "utf8"));
  const newUrl = "http://127.0.0.1:3637";
  clock();
  const requests: string[] = [];
  f.setResponse(async (url) => {
    requests.push(String(url));
    if (requests.length === 1) {
      writeSecretFile(record, JSON.stringify({ ...original, url: newUrl }));
      throw refused();
    }
    return String(url).endsWith("/take") ? Response.json(go) : new Response(null, { status: 204 });
  });
  expect(await run(["wait", reviewId], f.io)).toBe(0);
  expect(requests).toEqual([
    `${original.url}/api/v1/reviews/${reviewId}/take`,
    `${newUrl}/api/v1/reviews/${reviewId}/take`,
    `${newUrl}/api/v1/deliveries/${go.deliveryId}/confirm`,
  ]);
  expect(f.stderr).toEqual([]);
});

test.each([502, 503, 504])("a hub %i retries and returns go", async (status) => {
  const f = await commandFixture();
  clock();
  const gateway =
    status === 502
      ? new Response("Bad gateway", { status })
      : Response.json({ error: { code: "internal", message: "Unavailable" } }, { status });
  const take = vi.fn().mockResolvedValueOnce(gateway).mockResolvedValueOnce(Response.json(go));
  f.setResponse(take);
  expect((await takeFeedback(f.dir, hub, reviewId, 10)).result).toEqual(go);
  expect(take).toHaveBeenCalledTimes(2);
});

test.each([1, 0])("backoff grows to its cap and resets after pending (random %i)", async (random) => {
  const f = await commandFixture();
  clock();
  vi.spyOn(Math, "random").mockReturnValue(random);
  const times: number[] = [];
  f.setResponse(async () => {
    times.push(performance.now());
    if (times.length === 8) return Response.json({ kind: "pending", reviewId, waitedSeconds: 0 });
    if (times.length === 10) return Response.json(go);
    throw refused();
  });
  expect((await takeFeedback(f.dir, hub, reviewId, 90)).result).toEqual(go);
  const delays = times.slice(1).map((time, index) => time - (times[index] ?? 0));
  const factor = random === 1 ? 1 : 0.5;
  const streak = [500, 1000, 2000, 4000, 8000, 10000, 10000].map((ms) => ms * factor);
  expect(delays).toEqual([...streak, 25000, 500 * factor]);
});

test("a lost take response is delivered once after its lease expires", async () => {
  const { f, mailbox, request } = await mailboxServer();
  const comment = await mailbox.thread();
  await mailbox.send();
  clock(mailbox.advance);
  const answers: { kind: string; at: number }[] = [];
  f.setResponse(async (url, init) => {
    const response = await request(url, init);
    if (String(url).endsWith("/take")) {
      const answer = WaitResult.parse(await response.clone().json());
      answers.push({ kind: answer.kind, at: performance.now() });
      if (answers.length === 1) throw new Error("lost answer");
    }
    return response;
  });
  expect(await run(["wait", mailbox.reviewId, "--timeout", "180"], f.io)).toBe(0);
  expect(answers[0]).toEqual({ kind: "go", at: 0 });
  expect(answers.slice(1, -1)).toContainEqual({ kind: "pending", at: expect.any(Number) });
  expect(answers.at(-1)?.at).toBeGreaterThan(LEASE_SECONDS * 1000);
  expect(f.stdout).toHaveLength(1);
  expect(JSON.parse(f.stdout[0] ?? "")).toMatchObject({ kind: "go", comments: [{ id: comment.commentId }] });
  expect(f.stderr).toEqual([]);
  mailbox.advance(LEASE_SECONDS * 1000 + 1);
  expect((await mailbox.take()).kind).toBe("pending");
});

test("a local wait on a deleted review fails on the first take", async () => {
  const { f, mailbox, request } = await mailboxServer();
  expect((await mailbox.request(`/reviews/${mailbox.reviewId}`, "DELETE")).status).toBe(204);
  await mailbox.blobCleanup();
  const take = vi.fn(request);
  f.setResponse(take);
  expect(await run(["wait", mailbox.reviewId], f.io)).toBe(1);
  expect(take).toHaveBeenCalledTimes(1);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual([`recense: review ${mailbox.reviewId} was deleted or never existed\n`]);
});

test("a hub 401 prints the credential line on the first take", async () => {
  const f = await commandFixture();
  attach(f.dir);
  const take = vi.fn(async () => new Response(null, { status: 401 }));
  f.setResponse(take);
  expect(await run(["wait", reviewId], f.io)).toBe(1);
  expect(take).toHaveBeenCalledTimes(1);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual([
    `recense: the hub at ${hub.url} rejected this machine's credential. Run recense detach, then attach again. Nothing was changed.\n`,
  ]);
});

test.skipIf(process.getuid?.() === 0)(
  "a refused hub with an unwritable state folder fails on the first take",
  async () => {
    const f = await commandFixture();
    attach(f.dir);
    const take = vi.fn().mockRejectedValue(refused());
    f.setResponse(take);
    await chmod(f.dir, 0o500);
    try {
      expect(await run(["wait", reviewId], f.io)).toBe(1);
      expect(take).toHaveBeenCalledTimes(1);
      expect(f.stdout).toEqual([]);
      expect(f.stderr).toEqual([`${refusalLine} ${sandboxHint}\n`]);
    } finally {
      await chmod(f.dir, 0o700);
    }
  },
);

test("a hub that stays down fails with its last error at the wait deadline", async () => {
  const f = await commandFixture();
  attach(f.dir);
  clock();
  const take = vi.fn().mockRejectedValueOnce(new Error("dropped")).mockRejectedValue(refused());
  f.setResponse(take);
  expect(await run(["wait", reviewId, "--timeout", "60"], f.io)).toBe(1);
  expect(take.mock.calls.length).toBeGreaterThan(1);
  expect(performance.now()).toBe(60000);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual([`${refusalLine}\n`]);
});

test("a local server still down after the grace hands the take and confirmation to direct mode", async () => {
  workInThread(executors);
  const f = await directFixture();
  const { result } = await f.publish();
  const reviewer = await f.reviewer();
  expect(
    (await reviewer.request(`/reviews/${result.reviewId}/sends`, { revision: 1, kind: "go", instruction: "Continue" }))
      .status,
  ).toBe(201);
  clock();
  const proof = provenTestServer(f.stateDir);
  const fetcher = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const response = proof(url, init);
    if (response) return response;
    await rm(join(f.stateDir, "server.json"));
    throw refused();
  });
  vi.stubGlobal("fetch", fetcher);
  const out = f.output();
  expect(await run(["wait", result.reviewId, "--timeout", "60"], out.io)).toBe(0);
  expect(performance.now()).toBeCloseTo(LOCAL_GRACE_MS);
  expect(out.stdout).toHaveLength(1);
  expect(JSON.parse(out.stdout[0] ?? "")).toMatchObject({ kind: "go", instructions: ["Continue"] });
  expect(out.stderr).toEqual([]);
  expect(
    await reviewer.db.read((q) =>
      q.values(sql`select confirmed_at is not null from deliveries where owner_id = ${reviewer.ownerId}`),
    ),
  ).toEqual([[1]]);
});

test("direct fallback reports progress and pending from the start of the HTTP wait", async () => {
  workInThread(executors);
  const f = await directFixture();
  const {
    result: { reviewId },
  } = await f.publish();
  writeSecretFile(join(f.stateDir, "agent.token"), `em_${"a".repeat(43)}`);
  const proof = provenTestServer(f.stateDir);
  let takes = 0;
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    const response = proof(url, init);
    if (response) return response;
    if (++takes === 1) return Response.json({ kind: "pending", reviewId, waitedSeconds: 0 });
    await rm(join(f.stateDir, "server.json"));
    throw refused();
  });
  clock();
  vi.spyOn(Math, "random").mockReturnValue(1);
  const progress = vi.fn(async (_seconds: number) => {});
  const target = await resolveTarget(f.stateDir);
  const delivery = await takeFeedback(f.stateDir, target, reviewId, 85, {
    progress,
    signal: new AbortController().signal,
  });
  expect(delivery).toEqual({ result: { kind: "pending", reviewId, waitedSeconds: 85 }, target: { via: "direct" } });
  expect(progress.mock.calls).toEqual([[25], [80]]);
  expect(takes).toBe(2);
});

test("a local wait that times out during the grace prints pending", async () => {
  const f = await commandFixture();
  clock();
  f.setResponse(async () => {
    throw refused();
  });
  expect(await run(["wait", reviewId, "--timeout", "5"], f.io)).toBe(0);
  expect(f.stdout).toEqual([`${JSON.stringify({ kind: "pending", reviewId, waitedSeconds: 5 })}\n`]);
  expect(f.stderr).toEqual([]);
});

test("feedback on a dropped local connection still fails after one take", async () => {
  const f = await commandFixture();
  const take = vi.fn().mockRejectedValue(new Error("dropped"));
  f.setResponse(take);
  expect(await run(["feedback", reviewId], f.io)).toBe(1);
  expect(take).toHaveBeenCalledTimes(1);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual(["recense: Could not contact the recense server.\n"]);
});
