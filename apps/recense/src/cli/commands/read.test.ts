import { join } from "node:path";
import { LinkRead, PairingCreated, RevisionView } from "@recense/contract";
import { expect, test, vi } from "vitest";
import { run } from "../../main.ts";
import * as executors from "../../server/publish/executor.ts";
import { workInThread } from "../../test/in-thread-worker.ts";
import { directFixture } from "../direct-test-support.ts";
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

test("bad links fail before discovery and an older server gets an update message", async () => {
  const f = await commandFixture();
  expect(await run(["read", "https://example.com/"], f.io)).toBe(1);
  expect(f.fetcher).not.toHaveBeenCalled();
  expect(f.stderr.splice(0)).toEqual(["recense: not a recense review link\n"]);
  const link = "/r/11111111-1111-4111-8111-111111111111?tab=writeup&from=1#topic-seeds";
  expect(await run(["read", link], f.io)).toBe(1);
  expect(f.stderr).toEqual(["recense: the recense server needs an update to read links.\n"]);
  expect(f.stdout).toEqual([]);
});

test("escapes a bidi override on stdout while preserving the original Markdown in JSON", async () => {
  const f = await commandFixture(["link-read"]);
  const reviewId = "11111111-1111-4111-8111-111111111111";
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
  const stdout = f.stdout.join("");
  expect(stdout).toContain("\\u202e");
  expect(stdout).not.toContain("\u202e");
  expect(JSON.parse(stdout).markdown).toBe(markdown);
});
