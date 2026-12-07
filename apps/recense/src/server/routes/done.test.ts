import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { DoneView, InboxList, LIMITS } from "@recense/contract";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { doneRowsQuery, listDone } from "../../db/repo/done.ts";
import * as t from "../../db/schema.ts";
import { error, mailboxFixture } from "../mailbox/test-support.ts";

let f: Awaited<ReturnType<typeof mailboxFixture>>;
beforeEach(async () => {
  f = await mailboxFixture();
});
afterEach(async () => {
  await f.cleanup();
});

function row(overrides: Partial<typeof t.reviews.$inferInsert> = {}) {
  const id = randomUUID();
  return {
    id,
    ownerId: f.ownerId,
    originInstanceId: f.instanceId,
    reviewKey: id,
    title: "Synthetic review",
    state: "settled" as const,
    updatedAt: f.deps.now(),
    ...overrides,
  };
}

async function seed(rows: ReturnType<typeof row>[]) {
  await f.db.transaction(async (q) => {
    for (let start = 0; start < rows.length; start += 100) {
      const batch = rows.slice(start, start + 100);
      await q.insert(t.reviews).values(batch);
      await q
        .insert(t.revisions)
        .values(batch.map(({ id, ownerId }) => ({ ownerId, reviewId: id, seq: 1, contentKey: randomUUID() })));
    }
  });
}

async function list(params: Record<string, string> = {}, who: "reviewer" | "foreign" = "reviewer") {
  const response = await f.request(`/done?${new URLSearchParams(params)}`, "GET", undefined, who);
  expect(response.status).toBe(200);
  return DoneView.parse(await response.json());
}

test("Done pages through timestamp ties and searches and filters beyond the inbox cap", async () => {
  const machine = { id: randomUUID(), name: "Archive" };
  const repoId = randomUUID();
  await f.db.transaction(async (q) => {
    await q.insert(t.instances).values(machine);
    await q.insert(t.repos).values({ id: repoId, ownerId: f.ownerId, key: "b".repeat(64), name: "Atlas" });
  });
  const recent = Array.from({ length: LIMITS.inboxItems + 1 }, () => row({ project: "Workshop" }));
  const old = row({
    title: "Navigation brief",
    repoId,
    originInstanceId: machine.id,
    branch: "issue-739",
    updatedAt: f.deps.now() - 30 * 86_400_000,
  });
  await seed([...recent, old]);
  await f.db.query((q) =>
    q.insert(t.revisions).values({
      ownerId: f.ownerId,
      reviewId: old.id,
      seq: 2,
      contentKey: randomUUID(),
      writeupEmpty: true,
    }),
  );

  const ids = [...recent.map(({ id }) => id).sort(), old.id];
  const machines = [machine, { id: f.instanceId, name: "Synthetic instance" }];
  const projects = ["Atlas", "Workshop"];
  const first = await list();
  expect(first).toMatchObject({ total: ids.length, more: true, machines, projects });
  let page = first;
  for (let offset = 0; offset < ids.length; offset += LIMITS.doneItems) {
    expect(page.items.map(({ id }) => id)).toEqual(ids.slice(offset, offset + LIMITS.doneItems));
    expect(page.total).toBe(ids.length);
    expect(page.more).toBe(offset + LIMITS.doneItems < ids.length);
    const last = page.items.at(-1);
    if (!last) throw new Error("Missing cursor row");
    page = await list({ beforeAt: last.updatedAt, beforeId: last.id });
  }
  expect(page).toEqual({ items: [], total: ids.length, more: false, machines, projects });
  const filters: Record<string, string>[] = [
    { kind: "publish" },
    { machine: machine.id },
    { project: "Atlas" },
    { q: "nvgt 739 arc atls" },
  ];
  for (const filter of filters) {
    expect(await list(filter)).toEqual({
      items: [
        {
          id: old.id,
          title: old.title,
          kind: "publish",
          state: "settled",
          origin: machine,
          project: "Atlas",
          branch: old.branch,
          updatedAt: new Date(old.updatedAt).toISOString(),
          newestRevision: 2,
          tags: [],
        },
      ],
      total: 1,
      more: false,
      machines,
      projects,
    });
  }
  expect(await list({ q: "   " })).toEqual(first);
  expect(await list({ kind: "review", project: "Atlas" })).toEqual({
    items: [],
    total: 0,
    more: false,
    machines,
    projects,
  });
});

test("the Done plan reads reviews once without joining done rows back to a derived set", async () => {
  await seed([row({ project: "Atlas" }), row({ project: "Charts" }), row({ project: null })]);
  const plan = await f.db.read((q) => {
    const statement = doneRowsQuery(f.ownerId, q);
    return q.values<[number, number, number, string]>(sql`EXPLAIN QUERY PLAN ${statement.getSQL()}`);
  });
  const details = plan.map((step) => step[3]);
  expect(details.filter((line) => /^(SEARCH|SCAN) reviews\b/i.test(line))).toHaveLength(1);
  expect(details.join("\n")).not.toMatch(/\b(done|facets)\b/i);
});

test("Done reads rows and facets together, then tags for the whole page in one query", async () => {
  await seed([row({ project: "Atlas" }), row({ project: "Atlas" }), row({ project: "Charts" })]);
  const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
  const exec = vi.spyOn(DatabaseSync.prototype, "exec");
  try {
    const view = await listDone(f.ownerId, f.db, { project: "Atlas" });
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(prepare.mock.calls[1]?.[0]).toContain('from "item_tags"');
    expect(exec).not.toHaveBeenCalled();
    expect(view).toMatchObject({ items: [{ tags: [] }, { tags: [] }], total: 2, projects: ["Atlas", "Charts"] });
  } finally {
    exec.mockRestore();
    prepare.mockRestore();
  }
});

test("machine and project filters keep distinct facets across machines that share a project", async () => {
  const archive = { id: randomUUID(), name: "Archive" };
  await f.db.query((q) => q.insert(t.instances).values(archive));
  const now = f.deps.now();
  const shared = row({ project: "Atlas", updatedAt: now });
  const archived = row({ project: "Atlas", originInstanceId: archive.id, updatedAt: now - 1 });
  const projectless = row({ project: null, originInstanceId: archive.id, updatedAt: now - 2 });
  await seed([shared, archived, projectless, row({ project: "Charts" })]);
  const facets = {
    machines: [archive, { id: f.instanceId, name: "Synthetic instance" }],
    projects: ["Atlas", "Charts"],
  };

  const byMachine = await list({ machine: archive.id });
  expect(byMachine).toMatchObject({ ...facets, total: 2, more: false });
  expect(byMachine.items.map(({ id, project }) => [id, project])).toEqual([
    [archived.id, "Atlas"],
    [projectless.id, null],
  ]);
  const byProject = await list({ project: "Atlas" });
  expect(byProject).toMatchObject({ ...facets, total: 2, more: false });
  expect(byProject.items.map(({ id }) => id)).toEqual([shared.id, archived.id]);
});

test("filtered and searched Done pages keep every match across timestamp ties", async () => {
  const now = f.deps.now();
  const count = 2 * LIMITS.doneItems + 5;
  const rows = Array.from({ length: count }, (_, i) =>
    row({
      id: `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`,
      title: i % 3 === 0 ? "Release notes" : "Navigation brief",
      project: i % 2 === 0 ? "Atlas" : "Charts",
      updatedAt: now - Math.floor((count - i - 1) / 16),
    }),
  );
  await seed(rows.toReversed());
  const ordered = rows.toSorted((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  const cases: { params: Record<string, string>; expected: typeof rows }[] = [
    { params: { project: "Atlas" }, expected: ordered.filter((item) => item.project === "Atlas") },
    { params: { q: "brf nvgt" }, expected: ordered.filter((item) => item.title === "Navigation brief") },
  ];
  for (const { params, expected } of cases) {
    let cursor: Record<string, string> = {};
    for (let start = 0; start < expected.length; start += LIMITS.doneItems) {
      const page = await list({ ...params, ...cursor });
      const batch = expected.slice(start, start + LIMITS.doneItems);
      expect(page.total).toBe(expected.length);
      expect(page.more).toBe(start + LIMITS.doneItems < expected.length);
      expect(page.items.map(({ id }) => id)).toEqual(batch.map(({ id }) => id));
      const last = page.items.at(-1);
      const expectedLast = batch.at(-1);
      if (!last || !expectedLast) throw new Error("Missing cursor row");
      expect(last.updatedAt).toBe(new Date(expectedLast.updatedAt).toISOString());
      cursor = { beforeId: last.id, beforeAt: last.updatedAt };
    }
    expect(await list({ ...params, ...cursor })).toMatchObject({ items: [], total: expected.length, more: false });
  }
});

test("Done includes active approvals and excludes open, grouped, binned, moved and foreign items", async () => {
  const now = f.deps.now();
  const repoId = randomUUID();
  const machine = { id: randomUUID(), name: "Synthetic instance" };
  const movedMachine = { id: randomUUID(), name: "Moved source" };
  await f.db.transaction(async (q) => {
    await q.insert(t.instances).values([machine, movedMachine]);
    await q.insert(t.repos).values({ id: repoId, ownerId: f.ownerId, key: "c".repeat(64), name: ".git" });
  });
  const approved = row({ state: "approved", approvedAt: now, repoId, title: "New atlas brief" });
  const retired = row({ title: "Atlas", project: "Charts", originInstanceId: machine.id, updatedAt: now - 1 });
  const grouped = row({ project: "Grouped" });
  const foreign = row({ ownerId: f.otherOwnerId, project: "Foreign" });
  await seed([
    approved,
    retired,
    grouped,
    foreign,
    row({ project: "Open", state: "open" }),
    row({ project: "Bin", binnedAt: now }),
    row({ project: "Moved", originInstanceId: movedMachine.id, movedToUrl: "https://example.com/r/synthetic" }),
  ]);
  await f.db.transaction(async (q) => {
    const groupId = randomUUID();
    await q.insert(t.reviewGroups).values({ id: groupId, ownerId: f.ownerId, name: "Group" });
    await q.insert(t.reviewGroupMembers).values({ ownerId: f.ownerId, reviewId: grouped.id, groupId });
    await q.insert(t.revisions).values({
      ownerId: f.ownerId,
      reviewId: retired.id,
      seq: 2,
      base: "d".repeat(40),
      writeupEmpty: true,
      contentKey: randomUUID(),
    });
  });

  const inbox = InboxList.parse(await (await f.request("/reviews", "GET")).json());
  expect(inbox.items.find(({ id }) => id === approved.id)?.list).toBe("active");
  const done = await list();
  expect(done.items.map(({ id }) => id)).toEqual([approved.id, retired.id]);
  expect(done.items[0]).toMatchObject({ state: "approved", project: null });
  expect(done.items[1]).toMatchObject({ state: "settled", kind: "review", project: "Charts", newestRevision: 2 });
  expect(done.total).toBe(2);
  expect(done.machines.map(({ id }) => id)).toEqual([f.instanceId, machine.id].sort());
  expect(done.projects).toEqual(["Charts"]);
  expect(await list({ q: "atlas" })).toEqual(done);
  const other = await list({}, "foreign");
  expect(other.items.map(({ id }) => id)).toEqual([foreign.id]);
  expect(other.projects).toEqual(["Foreign"]);
});

test("docs name the moved local copy exception when an item stays in Settings → Done", async () => {
  for (const file of ["docs/api.md", "docs/usage.md"]) {
    const doc = await readFile(new URL(`../../../../../${file}`, import.meta.url), "utf8");
    const sentences = doc.replace(/\s+/g, " ").split(/[.!?] /);
    const promises = sentences.filter(
      (sentence) => sentence.includes("Settings → Done") && /\b(stays in|still available in)\b/i.test(sentence),
    );
    expect(promises.length, file).toBeGreaterThan(0);
    for (const sentence of promises) expect(sentence, file).toMatch(/moved local cop/i);
  }
});

test("Done rejects malformed queries and requires read scope", async () => {
  for (const query of ["beforeAt=yesterday", "kind=all", "machine=workshop", "q="])
    await error(await f.request(`/done?${query}`, "GET"), 400, "invalid_request");
  const q = "one two three four five six seven eight";
  await list({ q });
  await error(await f.request(`/done?${new URLSearchParams({ q: `${q} nine` })}`, "GET"), 400, "invalid_request");
  await error(await f.request("/done", "GET", undefined, "agent"), 403, "forbidden");
});
