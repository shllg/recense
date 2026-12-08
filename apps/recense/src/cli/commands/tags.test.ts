import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_TAGS_FEATURE, AgentReviewList, LIMITS, PublishManifest, PublishResponse } from "@recense/contract";
import { eq } from "drizzle-orm";
import { expect, test, vi } from "vitest";
import { itemTags, tags } from "../../db/schema.ts";
import { run } from "../../main.ts";
import { directFixture } from "../direct-test-support.ts";
import * as roots from "../publish/root.ts";
import { commandFixture, provenTestServer } from "../test-support.ts";
import { publishCommand } from "./publish.ts";

async function tagFixture(mode: string) {
  const f = await directFixture();
  if (mode === "http") {
    const server = await f.reviewer();
    const proof = provenTestServer(f.stateDir, [AGENT_TAGS_FEATURE]);
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      headers.set("Host", new URL(url).host);
      return proof(url, init) ?? server.app.request(String(url), { ...init, headers });
    });
  }
  return f;
}

test.each(["direct", "http"])("publish, ls and tags share item contributions over %s", async (mode) => {
  const f = await tagFixture(mode);
  await writeFile(join(f.source, "report.md"), "# Synthetic report\n");
  const out = f.output();
  await publishCommand(
    f.stateDir,
    f.configDir,
    ["report.md", "--tag", "evening", "--tag", " EVENING ", "--json"],
    out.io,
    f.source,
  );
  const { reviewId: id } = PublishResponse.parse(JSON.parse(out.stdout.join("")));
  const reviewer = await f.reviewer();
  expect(
    await reviewer.db.read((q) =>
      q
        .select({ by: tags.createdBy, machine: tags.createdInstanceId })
        .from(tags)
        .where(eq(tags.ownerId, reviewer.ownerId)),
    ),
  ).toEqual([{ by: "agent", machine: reviewer.instance.id }]);
  expect(
    await reviewer.db.read((q) =>
      q
        .select({ by: itemTags.addedBy, item: itemTags.itemId })
        .from(itemTags)
        .where(eq(itemTags.ownerId, reviewer.ownerId)),
    ),
  ).toEqual([{ by: "agent", item: id }]);
  const cli = async (...args: string[]) => {
    const result = f.output();
    expect(await run(args, result.io)).toBe(0);
    expect(result.stderr).toEqual([]);
    return result.stdout;
  };
  expect(await cli("tags", id)).toEqual(["evening\tagent\n"]);
  expect(await cli("tags", id, "--add", "later")).toEqual(["evening\tagent\n", "later\tagent\n"]);
  expect(await cli("tags", id, "--remove", "EVENING", "--json")).toEqual([
    '{"tags":[{"name":"later","addedBy":["agent"]}]}\n',
  ]);
  const list = AgentReviewList.parse(JSON.parse((await cli("ls", "--tag", "Later", "--json")).join("")));
  expect(list.items).toMatchObject([{ id, tags: [{ name: "later", addedBy: ["agent"] }], newest: { revision: 1 } }]);
  expect(await cli("ls", "--tag", "evening")).toEqual([]);
  const manifest = PublishManifest.parse(JSON.parse(await readFile(f.manifest, "utf8")));
  manifest.tags = ["Weekend"];
  await writeFile(f.manifest, JSON.stringify(manifest));
  await publishCommand(
    f.stateDir,
    f.configDir,
    ["--manifest", f.manifest, "--review", id, "--tag", "weekend", "--tag", "Sun"],
    f.output().io,
    f.source,
  );
  expect(await cli("tags", id)).toEqual(["later\tagent\n", "Sun\tagent\n", "Weekend\tagent\n"]);
});

test.each(["direct", "http"])(
  "a tag change on a moved local copy names the hub and next step over %s",
  async (mode) => {
    const f = await tagFixture(mode);
    const { reviewId, db, ownerId } = await f.publishMoved();
    const out = f.output();
    expect(await run(["tags", reviewId, "--add", "Evening"], out.io)).toBe(1);
    expect(out.stderr).toEqual(["recense: This review moved to https://hub.example. Attach again.\n"]);
    expect(out.stdout).toEqual([]);
    expect(await run(["tags", reviewId, "--json"], out.io)).toBe(0);
    expect(out.stdout).toEqual(['{"tags":[]}\n']);
    expect(await db.read((q) => q.select().from(tags).where(eq(tags.ownerId, ownerId)))).toEqual([]);
  },
);

test("older servers receive only capability probes from tagged publish, filtered ls and tags", async () => {
  const f = await commandFixture();
  vi.spyOn(roots, "worktreeRoot").mockResolvedValue(null);
  await mkdir(f.configDir, { recursive: true });
  const doc = join(f.configDir, "report.md");
  await writeFile(doc, "# Synthetic report\n");
  await writeFile(join(f.configDir, "config.json"), JSON.stringify({ docRoots: [f.configDir] }));
  await writeFile(join(f.dir, "instance.json"), JSON.stringify({ id: randomUUID() }));
  for (const args of [
    ["publish", doc, "--tag", "evening"],
    ["ls", "--tag", "evening"],
    ["tags", randomUUID()],
  ]) {
    expect(await run(args, f.io)).toBe(1);
    expect(f.stderr.splice(0)).toEqual(["recense: the recense server needs an update to use tags.\n"]);
    expect(f.stdout).toEqual([]);
    expect(f.fetcher.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(["/api/v1/capabilities"]);
    f.fetcher.mockClear();
  }
});

test("invalid tag flags, duplicate filters and excessive distinct publish tags fail locally with one line", async () => {
  const f = await directFixture();
  const nine = Array.from({ length: LIMITS.agentItemTags + 1 }, (_, i) => ["--tag", String(i)]).flat();
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  for (const [args, exitCode, message] of [
    [["publish", "--manifest", f.manifest, "--key", "test", ...nine], 1, /8 distinct tags/],
    [["publish", "report.md", "--tag", "bad\n/"], 1, /--tag/],
    [["publish", "report.md", "--tag"], 1, /usage: recense publish/],
    [["publish", "report.md", "--tag", "--new"], 1, /usage: recense publish/],
    [["ls", "--tag"], 2, /Usage: recense ls/],
    [["ls", "--tag", "--json"], 2, /Usage: recense ls/],
    [["ls", "--tag", "ok", "--tag", "again"], 2, /Usage/],
    [["tags", randomUUID(), "--add"], 2, /Usage: recense tags/],
    [["tags", randomUUID(), "--add", "--json"], 2, /Usage: recense tags/],
    [["tags", randomUUID(), "--remove"], 2, /Usage: recense tags/],
    [["tags", randomUUID(), "--remove", "--json"], 2, /Usage: recense tags/],
    [["tags", randomUUID(), "--add", "bad/"], 2, /--add/],
    [["tags", randomUUID(), "--add", " A ", "--remove", "a"], 2, /only once/],
  ] as const) {
    const out = f.output();
    expect(await run([...args], out.io), args.join(" ")).toBe(exitCode);
    expect(out.stderr).toHaveLength(1);
    expect(out.stderr[0]?.trimEnd().split("\n")).toHaveLength(1);
    expect(out.stderr[0]).toMatch(message);
    expect(out.stdout).toEqual([]);
  }
  expect(fetcher).not.toHaveBeenCalled();
});
