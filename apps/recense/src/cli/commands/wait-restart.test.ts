import { randomUUID } from "node:crypto";
import { chmod, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { LEASE_SECONDS, MODE_LABELS, PDF_PAGE_FEATURE, WaitResult } from "@recense/contract";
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
const unansweredLine = (url: string) =>
  `recense: the hub at ${url} did not answer. The request may have reached it; check before trying again.\n`;
function attach(dir: string, url: string = hub.url) {
  writeSecretFile(join(dir, "attach.json"), JSON.stringify({ hubId: randomUUID(), hubUrl: url, hubName: "Synthetic" }));
  writeSecretFile(join(dir, "hub.token"), hub.token);
}

function cutAnswer(status = 200, error = new TypeError("connection reset")) {
  return new Response(
    new ReadableStream({
      start(stream) {
        stream.enqueue(new TextEncoder().encode('{"kind":'));
      },
      pull(stream) {
        stream.error(error);
      },
    }),
    { status },
  );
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

test.each(["cut hub answer", "dropped hub", "refused hub", "refused local"])(
  "%s take retries and returns go",
  async (failure) => {
    const f = await commandFixture();
    if (failure !== "refused local") attach(f.dir);
    const target = await resolveTarget(f.dir);
    clock();
    const take = vi.fn();
    if (failure === "cut hub answer") take.mockResolvedValueOnce(cutAnswer());
    else take.mockRejectedValueOnce(failure === "dropped hub" ? new Error("dropped") : refused());
    take.mockResolvedValueOnce(Response.json(go));
    f.setResponse(take);
    expect(await takeFeedback(f.dir, target, reviewId, 10)).toEqual({ result: go, target });
    expect(take).toHaveBeenCalledTimes(2);
  },
);

test("a dropped take on a plain-HTTP loopback hub exits after one request", async () => {
  const f = await commandFixture();
  const url = "http://127.0.0.1:3637";
  attach(f.dir, url);
  const pause = clock();
  const take = vi.fn().mockRejectedValue(new Error("dropped"));
  f.setResponse(take);
  expect(await run(["wait", reviewId, "--timeout", "60"], f.io)).toBe(1);
  expect(take).toHaveBeenCalledTimes(1);
  expect(String(take.mock.calls[0]?.[0])).toBe(`${url}/api/v1/reviews/${reviewId}/take`);
  expect(pause).not.toHaveBeenCalled();
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual([unansweredLine(url)]);
});

test.each([
  ["local", "EACCES", "fetch"],
  ["local", "EPERM", "fetch"],
  ["local", "EPERM", "body"],
  ["hub", "EACCES", "fetch"],
  ["hub", "EPERM", "fetch"],
  ["hub", "EACCES", "body"],
])("a %s wait stops on a %s denial during %s", async (via, code, stage) => {
  const f = await commandFixture();
  if (via === "hub") attach(f.dir);
  const pause = clock();
  const denied = new TypeError("fetch failed", { cause: { code } });
  const take =
    stage === "fetch" ? vi.fn().mockRejectedValue(denied) : vi.fn().mockResolvedValue(cutAnswer(200, denied));
  f.setResponse(take);
  expect(await run(["wait", reviewId, "--timeout", "60"], f.io)).toBe(1);
  expect(take).toHaveBeenCalledTimes(1);
  expect(pause).not.toHaveBeenCalled();
  expect(f.stdout).toEqual([]);
  const localLine =
    stage === "fetch"
      ? "recense: Could not contact the recense server.\n"
      : "recense: The recense server returned an invalid response.\n";
  expect(f.stderr).toEqual([via === "local" ? localLine : unansweredLine(hub.url)]);
});

test.each(["before the first take", "after a lost take"])("a denied local proof %s ends the wait", async (when) => {
  const f = await commandFixture();
  const proof = provenTestServer(f.dir);
  const pause = clock();
  let probes = 0;
  let takes = 0;
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    if (new URL(url).pathname === "/api/v1/capabilities") {
      if (++probes === (when === "before the first take" ? 2 : 3))
        throw new TypeError("fetch failed", { cause: { code: "EPERM" } });
      return proof(url, init);
    }
    takes++;
    throw refused();
  });
  expect(await run(["wait", reviewId, "--timeout", "60"], f.io)).toBe(1);
  expect(takes).toBe(when === "before the first take" ? 0 : 1);
  expect(pause).toHaveBeenCalledTimes(takes);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual(["recense: Could not authenticate the recense server.\n"]);
});

test("a local restart uses the newly proven server's URL and features for the next take", async () => {
  const features = [PDF_PAGE_FEATURE];
  const f = await commandFixture(features);
  const record = join(f.dir, "server.json");
  const original = JSON.parse(await readFile(record, "utf8"));
  const newUrl = "http://127.0.0.1:3637";
  clock();
  const requests: string[] = [];
  const accepts: string[][] = [];
  f.setResponse(async (url, init) => {
    requests.push(String(url));
    if (String(url).endsWith("/take")) accepts.push(JSON.parse(String(init?.body)).accepts);
    if (requests.length === 1) {
      features.length = 0;
      writeSecretFile(record, JSON.stringify({ ...original, url: newUrl }));
      throw refused();
    }
    return String(url).endsWith("/take") ? Response.json(go) : new Response(null, { status: 204 });
  });
  expect(await run(["wait", reviewId], f.io)).toBe(0);
  expect(accepts).toEqual([["closed", "pdf-page"], ["closed"]]);
  expect(requests).toEqual([
    `${original.url}/api/v1/reviews/${reviewId}/take`,
    `${newUrl}/api/v1/reviews/${reviewId}/take`,
    `${newUrl}/api/v1/deliveries/${go.deliveryId}/confirm`,
  ]);
  expect(f.stderr).toEqual([]);
});

test.each([true, false])(
  "a restarted hub changes page comment support to %s before the next take",
  async (supported) => {
    const features = supported ? [] : [PDF_PAGE_FEATURE];
    const f = await commandFixture(features);
    attach(f.dir);
    clock();
    const accepts: string[][] = [];
    f.setResponse(async (url, init) => {
      if (String(url).endsWith("/confirm")) return new Response(null, { status: 204 });
      accepts.push(JSON.parse(String(init?.body)).accepts);
      if (accepts.length === 1) {
        if (supported) features.push(PDF_PAGE_FEATURE);
        else features.length = 0;
        throw refused();
      }
      return Response.json(go);
    });
    expect(await run(["wait", reviewId], f.io)).toBe(0);
    const withPages = ["closed", "pdf-page"];
    expect(accepts).toEqual(supported ? [["closed"], withPages] : [withPages, ["closed"]]);
  },
);

test.each(["refused", "gateway", "cut"])("a %s hub capabilities retry backs off before taking again", async (loss) => {
  const f = await commandFixture([PDF_PAGE_FEATURE]);
  attach(f.dir);
  vi.spyOn(Math, "random").mockReturnValue(1);
  const pause = clock();
  f.fetcher.mockRejectedValueOnce(refused());
  if (loss === "refused") f.fetcher.mockRejectedValueOnce(refused());
  else f.fetcher.mockResolvedValueOnce(loss === "gateway" ? new Response(null, { status: 503 }) : cutAnswer());
  f.setResponse(async () => Response.json(go));
  expect((await takeFeedback(f.dir, hub, reviewId, 10)).result).toEqual(go);
  expect(f.fetcher.mock.calls.map(([url]) => new URL(url).pathname.split("/").at(-1))).toEqual([
    "take",
    "capabilities",
    "capabilities",
    "take",
  ]);
  expect(pause.mock.calls.map(([ms]) => ms)).toEqual([500, 1000]);
});

test.each(["denied", "invalid"])("a %s hub capabilities response stops a reconnect", async (failure) => {
  const f = await commandFixture();
  attach(f.dir);
  const pause = clock();
  f.fetcher.mockRejectedValueOnce(refused());
  if (failure === "denied") f.fetcher.mockRejectedValueOnce(new Error("denied", { cause: { code: "EACCES" } }));
  else f.fetcher.mockResolvedValueOnce(Response.json({}));
  await expect(takeFeedback(f.dir, hub, reviewId, 10)).rejects.toThrow(
    failure === "denied" ? "connection failed" : "not a recense hub",
  );
  expect(f.fetcher).toHaveBeenCalledTimes(2);
  expect(pause).toHaveBeenCalledOnce();
});

test.each([502, 503, 504])("a hub %i retries and returns go", async (status) => {
  const f = await commandFixture();
  attach(f.dir);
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

test("a server returning in the final grace pause gets the next takes, with backoff after another drop", async () => {
  const f = await commandFixture();
  const target = await resolveTarget(f.dir);
  const record = join(f.dir, "server.json");
  const original = JSON.parse(await readFile(record, "utf8"));
  const url = "http://127.0.0.1:3637";
  vi.spyOn(Math, "random").mockReturnValue(1);
  clock(() => {
    if (performance.now() === LOCAL_GRACE_MS) writeSecretFile(record, JSON.stringify({ ...original, url }));
  });
  const takes: number[] = [];
  f.setResponse(async () => {
    takes.push(performance.now());
    if (takes.length === 1) await rm(record);
    if (takes.length <= 2) throw refused();
    return Response.json(go);
  });
  expect(await takeFeedback(f.dir, target, reviewId, 60)).toEqual({ result: go, target: { ...target, url } });
  expect(takes).toEqual([0, LOCAL_GRACE_MS, LOCAL_GRACE_MS + 10_000]);
});

test.each([1, 0])("backoff grows to its cap and resets after pending (random %i)", async (random) => {
  const f = await commandFixture();
  attach(f.dir);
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
      if (answers.length === 1) return cutAnswer();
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

test.each([401, 404])("a cut local %i answer ends the wait on the first take", async (status) => {
  const f = await commandFixture();
  const pause = clock();
  const take = vi.fn(async () => cutAnswer(status));
  f.setResponse(take);
  expect(await run(["wait", reviewId, "--timeout", "5"], f.io)).toBe(1);
  expect(take).toHaveBeenCalledTimes(1);
  expect(pause).not.toHaveBeenCalled();
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual(["recense: The recense server returned an invalid response.\n"]);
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

test.each([
  { outcome: "go", jitter: 1, rounds: [1, 0.5, 0] },
  // The second backoff ends 25 ms before the deadline.
  { outcome: "pending", jitter: 0.3, rounds: [1, 0.675, 0] },
  { outcome: "refused", jitter: 1, rounds: [1, 0.5, 0] },
])("the final hub take answers $outcome at the deadline", async ({ outcome, jitter, rounds }) => {
  const f = await commandFixture();
  attach(f.dir);
  clock();
  vi.spyOn(Math, "random").mockReturnValue(jitter);
  const waits: number[] = [];
  const pending = { kind: "pending", reviewId, waitedSeconds: 0 };
  f.setResponse(async (url, init) => {
    if (String(url).endsWith("/confirm")) return new Response(null, { status: 204 });
    waits.push(JSON.parse(String(init?.body)).waitSeconds);
    if (performance.now() < 1000) throw new Error("dropped");
    if (outcome === "refused") throw refused();
    return Response.json(outcome === "go" ? go : pending);
  });
  const code = await run(["wait", reviewId, "--timeout", "1"], f.io);
  expect(waits).toEqual(rounds);
  expect(performance.now()).toBe(1000);
  if (outcome === "refused") {
    expect(code).toBe(1);
    expect(f.stdout).toEqual([]);
    expect(f.stderr).toEqual([`${refusalLine}\n`]);
  } else {
    expect(code).toBe(0);
    expect(f.stdout.map((line) => JSON.parse(line))).toEqual([
      outcome === "go" ? go : { ...pending, waitedSeconds: 1 },
    ]);
    expect(f.stderr).toEqual([]);
  }
});

test.each([
  { change: "detached", at: 500, takes: 1 },
  { change: "token rotated", at: 1000, takes: 2 },
  { change: "hub changed", at: 500, takes: 1 },
  { change: "invalid attachment", at: 1000, takes: 2 },
])("a hub wait stops before retrying when $change during backoff", async ({ change, at, takes }) => {
  const f = await commandFixture();
  attach(f.dir);
  vi.spyOn(Math, "random").mockReturnValue(1);
  clock(async () => {
    if (performance.now() !== at) return;
    const record = join(f.dir, "attach.json");
    if (change === "detached") await rm(record);
    else if (change === "token rotated") writeSecretFile(join(f.dir, "hub.token"), `em_${"c".repeat(43)}`);
    else if (change === "hub changed") attach(f.dir, "https://replacement.example");
    else writeSecretFile(record, "{}");
  });
  const take = vi.fn().mockRejectedValue(refused());
  f.setResponse(take);
  expect(await run(["wait", reviewId, "--timeout", "1"], f.io)).toBe(1);
  expect(take).toHaveBeenCalledTimes(takes);
  expect(performance.now()).toBe(at);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual([`${refusalLine}\n`]);
});

test("a wait that cannot reach the hub at startup fails before taking or backing off", async () => {
  const f = await commandFixture();
  attach(f.dir);
  const pause = clock();
  const fetcher = vi.fn().mockRejectedValue(refused());
  vi.stubGlobal("fetch", fetcher);
  expect(await run(["wait", reviewId, "--timeout", "60"], f.io)).toBe(1);
  expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([`${hub.url}/api/v1/capabilities`]);
  expect(pause).not.toHaveBeenCalled();
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual([`${refusalLine}\n`]);
});

test.each(["missing", "unproven"])(
  "a %s local server after the grace hands the take and confirmation to direct mode",
  async (state) => {
    workInThread(executors);
    const f = await directFixture();
    const { result } = await f.publish();
    const reviewer = await f.reviewer();
    expect(
      (
        await reviewer.request(`/reviews/${result.reviewId}/sends`, {
          revision: 1,
          kind: "go",
          instruction: "Continue",
        })
      ).status,
    ).toBe(201);
    clock();
    const proof = provenTestServer(f.stateDir);
    const record = join(f.stateDir, "server.json");
    const original = JSON.parse(await readFile(record, "utf8"));
    const replacement = "http://127.0.0.1:3637";
    const fetcher = vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (new URL(url).origin === replacement) return Response.json({ api: 1, version: "0.1.0", features: [] });
      const response = proof(url, init);
      if (response) return response;
      if (state === "missing") await rm(record);
      else writeSecretFile(record, JSON.stringify({ ...original, url: replacement }));
      throw refused();
    });
    vi.stubGlobal("fetch", fetcher);
    const out = f.output();
    expect(await run(["wait", result.reviewId, "--timeout", "60"], out.io)).toBe(0);
    expect(performance.now()).toBeCloseTo(LOCAL_GRACE_MS);
    if (state === "unproven") {
      const probes = fetcher.mock.calls.filter(([url]) => new URL(url).origin === replacement);
      expect(probes.length).toBeGreaterThan(0);
      for (const [url, init] of probes) {
        expect(new URL(url).pathname).toBe("/api/v1/capabilities");
        expect(new Headers(init?.headers).has("Authorization")).toBe(false);
      }
    }
    expect(out.stdout).toHaveLength(1);
    expect(JSON.parse(out.stdout[0] ?? "")).toMatchObject({ kind: "go", instructions: ["Continue"] });
    expect(out.stderr).toEqual([]);
    expect(
      await reviewer.db.read((q) =>
        q.values(sql`select confirmed_at is not null from deliveries where owner_id = ${reviewer.ownerId}`),
      ),
    ).toEqual([[1]]);
  },
);

test("a slow lost round reports progress and the recovered go returns without another notification", async () => {
  const f = await commandFixture();
  attach(f.dir);
  clock();
  vi.spyOn(Math, "random").mockReturnValue(1);
  const progress = vi
    .fn<(seconds: number) => Promise<void>>()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValue(new Error("progress transport closed"));
  f.setResponse(
    vi
      .fn()
      .mockImplementationOnce(async () => {
        await pauses.pause(52_100);
        throw refused();
      })
      .mockImplementationOnce(async () => {
        await pauses.pause(23_000);
        return Response.json(go);
      }),
  );
  expect((await takeFeedback(f.dir, hub, reviewId, 90, { progress })).result).toEqual(go);
  expect(progress.mock.calls).toEqual([[52]]);
});

test("a lost round that overruns a 20-second wait reports its total only once", async () => {
  const f = await commandFixture();
  attach(f.dir);
  clock();
  f.setResponse(async () => {
    await pauses.pause(26_000);
    throw refused();
  });
  // Sending the final notification takes long enough to cross the next progress interval.
  const progress = vi.fn(async (_seconds: number) => pauses.pause(25_000));
  await expect(takeFeedback(f.dir, hub, reviewId, 20, { progress })).rejects.toThrow("connection refused");
  expect(progress.mock.calls).toEqual([[20]]);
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
  let lastNotification = performance.now();
  const progress = vi.fn(async (_seconds: number) => {
    const now = performance.now();
    expect(now - lastNotification).toBeLessThanOrEqual(26_000);
    lastNotification = now;
  });
  const target = await resolveTarget(f.stateDir);
  const delivery = await takeFeedback(f.stateDir, target, reviewId, 85, {
    progress,
    signal: new AbortController().signal,
  });
  expect(delivery).toEqual({ result: { kind: "pending", reviewId, waitedSeconds: 85 }, target: { via: "direct" } });
  expect(progress.mock.calls).toEqual([[25], [50], [75]]);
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
