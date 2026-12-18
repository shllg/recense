import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ItemRead, LinkRead, PairingCreated, RevisionView } from "@recense/contract";
import { expect, test, vi } from "vitest";
import { run } from "../../main.ts";
import * as executors from "../../server/publish/executor.ts";
import { workInThread } from "../../test/in-thread-worker.ts";
import { readLinkDirect } from "../direct/index.ts";
import { directFixture } from "../direct-test-support.ts";
import * as http from "../http.ts";
import { commandFixture, provenTestServer } from "../test-support.ts";

vi.mock("../../server/publish/executor.ts", async (original) => ({
  ...(await original<typeof import("../../server/publish/executor.ts")>()),
}));

test("the same copied URL works directly, through a proven local server and from an attached second machine", async () => {
  const f = await directFixture();
  workInThread(executors);
  const {
    result: { reviewId },
  } = await f.publish();
  const server = await f.reviewer();
  const view = RevisionView.parse(await (await server.request(`/reviews/${reviewId}/revisions/1`)).json());
  const id = view.writeup.sections.find((s) => s.key === "overview")?.blocks[0]?.id;
  const href = `https://copied.example/r/${reviewId}?tab=writeup&from=1#block-${id}`;
  async function read(stateDir: string) {
    const out = f.output();
    out.io.env.RECENSE_HOME = stateDir;
    expect(await run(["read", href], out.io), out.stderr.join("")).toBe(0);
    expect(out.stderr).toEqual([]);
    expect(out.stdout).toHaveLength(1);
    expect(out.stdout[0]?.trimEnd().split("\n")).toHaveLength(1);
    return LinkRead.parse(JSON.parse(out.stdout.join("")));
  }
  const direct = await read(f.stateDir);
  expect(direct).toMatchObject({ reviewId, spot: "paragraph", markdown: "Synthetic overview" });
  const proof = provenTestServer(f.stateDir, ["link-read"]);
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    expect(url.origin).toBe("http://127.0.0.1:3636");
    if (request.headers.has("X-Recense-Challenge")) return proof(url, init);
    request.headers.set("Host", url.host);
    return server.app.fetch(request);
  });
  expect(await read(f.stateDir)).toEqual(direct);
  const pairing = PairingCreated.parse(await (await server.request("/pairings", { purpose: "machine" })).json());
  const laptop = join(f.dir, "second-state");
  const out = f.output();
  out.io.env.RECENSE_HOME = laptop;
  expect(await run(["attach", pairing.url], out.io), out.stderr.join("")).toBe(0);
  expect(await read(laptop)).toEqual(direct);
});

test("a plain pub link returns the same Markdown and block ids directly and over HTTP", async () => {
  const f = await directFixture();
  workInThread(executors);
  await writeFile(join(f.source, "plan.md"), `# Synthetic plan\n\nReview this plan.\n\n${"water ".repeat(5000)}done`);
  await writeFile(
    f.manifest,
    JSON.stringify({
      version: 1,
      title: "Garden",
      topics: [],
      files: [{ path: "plan.md", role: "doc" }],
      writeup: { overview: "", tldr: "", decisions: null, topics: {} },
    }),
  );
  const {
    result: { reviewId },
  } = await f.publish();
  const href = `https://copied.example/r/${reviewId}?tab=docs&doc=plan.md&rev=1`;
  const read = async (...flags: string[]) => {
    const out = f.output();
    expect(await run(["read", href, ...flags], out.io), out.stderr.join("")).toBe(0);
    expect(out.stderr).toEqual([]);
    expect(out.stdout).toHaveLength(1);
    return ItemRead.parse(JSON.parse(out.stdout.join("")));
  };
  const direct = await read();
  expect(direct).toMatchObject({ reviewId, kind: "publish", spot: "item", linkedRevision: 1, revision: 1, page: 1 });
  expect(direct.markdown).toMatch(
    /\[block doc-[0-9a-f-]+\]\n\n> # Synthetic plan\n\n\[block doc-[0-9a-f-]+\]\n\n> Review this plan\./,
  );
  if (!direct.next) throw new Error("Missing cursor");
  const second = await read("--next", direct.next);
  expect(second.page).toBe(2);
  const server = await f.reviewer();
  const proof = provenTestServer(f.stateDir, ["item-read"]);
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    expect(url.origin).toBe("http://127.0.0.1:3636");
    if (request.headers.has("X-Recense-Challenge")) return proof(url, init);
    expect(url.pathname).toBe(`/api/v1/reviews/${reviewId}/read-item`);
    expect(await request.clone().json()).toEqual({ linkedRevision: 1, next: direct.next });
    request.headers.set("Host", url.host);
    return server.app.fetch(request);
  });
  expect(await read("--next", direct.next)).toEqual(second);
});

const plain = "/r/11111111-1111-4111-8111-111111111111";
const spot = `${plain}?tab=writeup&from=1#topic-seeds`;
test.each([
  { args: [] },
  { args: ["one", "two"] },
  { args: [spot, "--next", "1.2.3.4"] },
  { args: [plain, "--page", "1"] },
  { args: [plain, "--revision", "1"] },
  { args: [plain, "--next"] },
  { args: [plain, "--next", "1.2.0"] },
  { args: [plain, "--next", "0.1.0.0"] },
  { args: [plain, "--next", "1.2.3.4", "--next", "1.2.3.4"] },
])("read with arguments $args exits 2", async ({ args }) => {
  const f = await commandFixture();
  expect(await run(["read", ...args], f.io)).toBe(2);
  expect(f.stderr).toEqual(["recense: Usage: recense read <link> [--next <cursor>]\n"]);
  expect(f.stdout).toEqual([]);
  expect(f.fetcher).not.toHaveBeenCalled();
});

test("bad links fail before discovery and an older server gets an update message", async () => {
  const f = await commandFixture();
  expect(await run(["read", "https://example.com/"], f.io)).toBe(1);
  expect(f.fetcher).not.toHaveBeenCalled();
  expect(f.stderr.splice(0)).toEqual(["recense: not a recense review link\n"]);
  expect(await run(["read", plain], f.io)).toBe(1);
  expect(f.stderr.splice(0)).toEqual(["recense: the recense server needs an update to read whole items.\n"]);
  expect(await run(["read", spot], f.io)).toBe(1);
  expect(f.stderr).toEqual(["recense: the recense server needs an update to read links.\n"]);
  expect(f.stdout).toEqual([]);
});

test("allows 35 seconds for an HTTP read and escapes a bidi override in its JSON output", async () => {
  const f = await commandFixture(["link-read"]);
  const reviewId = "11111111-1111-4111-8111-111111111111";
  const request = vi.spyOn(http, "apiRequest");
  const markdown = "Seed\u202e plan";
  f.setResponse(async () =>
    Response.json({
      reviewId,
      linkedRevision: 1,
      latestRevision: 1,
      revision: 1,
      title: "Plan",
      spot: "topic",
      where: { area: "writeup", section: "Seeds" },
      markdown,
    }),
  );
  expect(await run(["read", `/r/${reviewId}?tab=writeup&from=1#topic-seeds`], f.io)).toBe(0);
  expect(request).toHaveBeenCalledWith(
    f.dir,
    expect.anything(),
    `/reviews/${reviewId}/read`,
    expect.objectContaining({ timeoutMs: 35_000 }),
  );
  const stdout = f.stdout.join("");
  expect(stdout).toContain("\\u202e");
  expect(stdout).not.toContain("\u202e");
  expect(JSON.parse(stdout).markdown).toBe(markdown);
});

test("direct link work gets a ten-second worker deadline and closes the executor on timeout", async () => {
  const f = await directFixture();
  const factory = workInThread(executors);
  const {
    result: { reviewId },
  } = await f.publish();
  const server = await f.reviewer();
  const view = RevisionView.parse(await (await server.request(`/reviews/${reviewId}/revisions/1`)).json());
  const block = view.writeup.sections[0]?.blocks[0];
  if (!block) throw new Error("Missing writeup block");
  const started = Promise.withResolvers<void>();
  const close = vi.fn(async () => {});
  factory.mockReturnValueOnce(
    Object.assign(
      () => {
        started.resolve();
        return new Promise<never>(() => {});
      },
      { close },
    ),
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const read = readLinkDirect(f.stateDir, reviewId, {
    search: { tab: "writeup", from: 1 },
    hash: `#block-${block.id}`,
  });
  expect(await Promise.race([started.promise.then(() => "worker"), read.then(() => "inline")])).toBe("worker");
  const timedOut = expect(read).rejects.toMatchObject({
    code: "too_large",
    serverMessage: "Reading the link timed out.",
  });
  await vi.advanceTimersByTimeAsync(9_999);
  expect(close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await timedOut;
  expect(close).toHaveBeenCalledOnce();
});
