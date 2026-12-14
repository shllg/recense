import {
  isRenderedHtmlDoc,
  LIMITS,
  MachineRegistered,
  PairingCreated,
  PublishMeta,
  PublishResponse,
  RevisionView,
  ThreadCreated,
} from "@recense/contract";
import { blockHash } from "@recense/core";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { snapshot } from "../../cli/attach/bundle.ts";
import { changedBlocks, files, revisions, writeups } from "../../db/schema.ts";
import { prepareImport } from "../import/prepare.ts";
import { publishReview } from "../mailbox/lifecycle-support.ts";
import { mailboxFixture } from "../mailbox/test-support.ts";
import { WorkTimeout } from "../publish/executor.ts";
import { executeWork } from "../publish/work.ts";

let f: Awaited<ReturnType<typeof mailboxFixture>>;
beforeEach(async () => {
  f = await mailboxFixture();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await f.cleanup();
});
async function publish(
  entries: { path: string; text: string | Uint8Array; view?: "source" | "rendered" }[],
  reviewKey = "b".repeat(64),
) {
  const files = await Promise.all(
    entries.map(async ({ text, ...entry }) => ({
      ...entry,
      role: "doc",
      ...(isRenderedHtmlDoc({ ...entry, role: "doc" }) ? { assets: [] } : {}),
      oldPath: null,
      oldBlob: null,
      flag: null,
      newBlob: await f.deps.blobs.put(f.ownerId, Buffer.from(text), "text/plain"),
    })),
  );
  return f.request(
    "/publish",
    "POST",
    {
      reviewKey,
      repo: null,
      branch: null,
      title: "Source",
      base: null,
      head: null,
      topics: [],
      writeup: { overview: "[source](sample.html)", tldr: "", decisions: null, topics: {} },
      files,
    },
    "agent",
  );
}
async function view(id: string, seq: number, fixture = f) {
  const response = await fixture.request(`/reviews/${id}/revisions/${seq}`, "GET");
  expect(response.status).toBe(200);
  return RevisionView.parse(await response.json());
}
async function changeId(path: string, text: string, divergent = false) {
  return `doc-${await blockHash(divergent ? `${path}\0source` : path)}-${await blockHash(text)}`;
}
async function exportReview(reviewId: string) {
  const exported = await f.db.query((q) =>
    snapshot(q, f.ownerId, f.instanceId, reviewId, "https://hub.example", Date.now(), false),
  );
  if (exported.kind !== "bundle") throw new Error("Missing export");
  return exported;
}

async function importReview(hub: typeof f, exported: Awaited<ReturnType<typeof exportReview>>) {
  const paired = PairingCreated.parse(await (await hub.request("/pairings", "POST", { purpose: "machine" })).json());
  const machine = MachineRegistered.parse(
    await (
      await hub.request("/machines", "POST", {
        secret: new URL(paired.url).hash.slice(1),
        instance: { id: f.instanceId, name: "Synthetic source" },
      })
    ).json(),
  );
  const hashes = new Set([
    ...exported.bundle.files.flatMap((row) => [row.oldBlob, row.newBlob, row.renderedBlob]),
    ...exported.bundle.writeups.flatMap((row) => [row.sourceBlob, row.renderedBlob]),
  ]);
  for (const hash of hashes)
    if (hash) {
      const bytes = await f.deps.blobs.get(f.ownerId, hash);
      if (!bytes) throw new Error("missing blob");
      await hub.deps.blobs.put(hub.ownerId, bytes, "application/octet-stream");
    }
  const imported = await hub.app.request("http://127.0.0.1:3636/api/v1/import", {
    method: "POST",
    headers: { Host: "127.0.0.1:3636", Authorization: `Bearer ${machine.token}`, "Content-Type": "application/json" },
    body: exported.json,
  });
  expect(imported.status, await imported.text()).toBe(201);
}

async function importedChangeIds(reviewId: string) {
  const exported = await exportReview(reviewId);
  const imported = await prepareImport(f.ownerId, exported.bundle, f.deps);
  f.deps.blobs.release(imported.holds);
  return imported.changedBlocks.map(({ blockId }) => blockId);
}

it("keeps every publish-level field in both writeup blobs and the revision through export and import", async () => {
  const everyPublishField = {
    links: [{ url: "https://example.com/notes", label: "Notes" }],
    repoUrl: "https://github.com/example/app",
    issueRefs: [{ number: 7, title: "Example issue", state: "open" }],
  } satisfies Required<PublishMeta>;
  const keys = Object.keys(PublishMeta.shape) as (keyof PublishMeta)[];
  const writeup = { overview: "See #7.", tldr: "", decisions: null, topics: {} };
  const { reviewId } = await publishReview(f, { writeup, ...everyPublishField });
  const revision = await view(reviewId, 1);
  const exported = await exportReview(reviewId);
  const [stored] = exported.bundle.writeups;
  if (!stored) throw new Error("Missing exported writeup");
  async function readBlob(hash: string) {
    const bytes = await f.deps.blobs.get(f.ownerId, hash);
    if (!bytes) throw new Error("Missing writeup blob");
    return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
  }
  const source = await readBlob(stored.sourceBlob);
  const rendered = await readBlob(stored.renderedBlob);
  expect(Object.keys(source)).toEqual([...Object.keys(writeup), ...keys]);
  expect(Object.keys(rendered)).toEqual(["sections", ...keys]);
  for (const key of keys) {
    expect(source[key]).toEqual(everyPublishField[key]);
    expect(rendered[key]).toEqual(everyPublishField[key]);
    expect(revision).toHaveProperty(key, everyPublishField[key]);
  }

  const hub = await mailboxFixture();
  try {
    await importReview(hub, exported);
    const imported = await hub.db.read((q) =>
      q
        .select()
        .from(writeups)
        .where(and(eq(writeups.ownerId, hub.ownerId), eq(writeups.revisionId, stored.revisionId)))
        .get(),
    );
    expect(imported).toMatchObject({ sourceBlob: stored.sourceBlob, renderedBlob: stored.renderedBlob });
  } finally {
    await hub.cleanup();
  }
});

it("publishes highlighted source and both views of Markdown", async () => {
  const response = await publish([
    { path: "sample.ts", text: "const a: number = 1;\r\n" },
    { path: "notes.md", text: "# Title *raw*" },
    { path: "notes.md", view: "source", text: "# Title *raw*" },
  ]);
  expect(response.status).toBe(200);
  const result = PublishResponse.parse(await response.json());
  const revision = await view(result.reviewId, 1);
  expect(revision.docs).toHaveLength(3);
  const source = revision.docs.find((doc) => doc.path === "sample.ts");
  expect(source).toMatchObject({ kind: "source", language: "ts", title: "sample.ts" });
  expect(source).not.toHaveProperty("changes");
  if (source?.kind !== "source") throw new Error("missing source");
  expect(source.lines).toHaveLength(1);
  expect(source.lines.flat().some((token) => token.syntax !== undefined)).toBe(true);
  expect(source.lines.flat().every((token) => !("light" in token) && !("dark" in token))).toBe(true);
  const raw = revision.docs.find((doc) => doc.path === "notes.md" && doc.kind === "source");
  if (raw?.kind !== "source") throw new Error("missing raw Markdown");
  expect(
    raw.lines
      .flat()
      .map((t) => t.text)
      .join(""),
  ).toBe("# Title *raw*");
  expect(revision.files.filter((file) => file.path === "notes.md").map((file) => file.view)).toEqual([
    undefined,
    "source",
  ]);
});

it("uses the Ruby shebang of an already counted source blob for its extensionless aliases", async () => {
  const text = "#!/usr/bin/ruby\ndef hello\nend\n";
  const response = await publish(["script.ts", "bin/hello", "bin/greet"].map((path) => ({ path, text })));
  expect(response.status).toBe(200);
  const { reviewId } = PublishResponse.parse(await response.json());
  const revision = await view(reviewId, 1);
  expect(revision.docs.find((doc) => doc.path === "script.ts")).toMatchObject({ kind: "source", language: "ts" });
  for (const path of ["bin/hello", "bin/greet"]) {
    const doc = revision.docs.find((doc) => doc.path === path);
    expect(doc).toMatchObject({ kind: "source", language: "rb" });
    if (doc?.kind !== "source") throw new Error("Missing source");
    expect(doc.lines[1]).toContainEqual({ text: "def", syntax: "keyword" });
  }
});

it.each([false, true])(
  "stores one row for an edited source paragraph in publish and import (also rendered: %s)",
  async (both) => {
    const entries = (word: string) => {
      const doc = { path: "guide.md", text: `# Fixed\n\nFirst\n${word}.\n\nLast.\n` };
      return [...(both ? [doc] : []), { ...doc, view: "source" as const }];
    };
    const first = PublishResponse.parse(await (await publish(entries("before"))).json());
    expect((await view(first.reviewId, 1)).docs.at(-1)).toHaveProperty("changes", []);
    expect((await publish(entries("after"))).status).toBe(200);
    const revision = await view(first.reviewId, 2);
    expect(revision.docs.at(-1)).toMatchObject({ kind: "source", changes: [{ start: 3, end: 4, revision: 2 }] });
    const blockId = `doc-${await blockHash("guide.md")}-${await blockHash("First after.")}`;
    expect(revision.changedBlocks).toEqual([{ blockId, revision: 2 }]);
    if (both) {
      const rendered = revision.docs[0];
      if (rendered?.kind !== "markdown") throw new Error("Missing rendered document");
      expect(rendered.blocks.find((block) => block.text.includes("after"))?.id).toBe(blockId);
    }
    const rows = (fixture: typeof f) =>
      fixture.db.read((q) =>
        q
          .select({ blockId: changedBlocks.blockId })
          .from(changedBlocks)
          .innerJoin(revisions, and(eq(revisions.ownerId, fixture.ownerId), eq(revisions.id, changedBlocks.revisionId)))
          .where(
            and(
              eq(changedBlocks.ownerId, fixture.ownerId),
              eq(revisions.reviewId, first.reviewId),
              eq(revisions.seq, 2),
            ),
          ),
      );
    expect(await rows(f)).toEqual([{ blockId }]);
    const hub = await mailboxFixture();
    try {
      await importReview(hub, await exportReview(first.reviewId));
      expect(await rows(hub)).toEqual([{ blockId }]);
    } finally {
      await hub.cleanup();
    }
  },
);

it.each([false, true])("tracks changes after a source parts timeout (also rendered: %s)", async (both) => {
  const entries = (text: string) => {
    const doc = { path: "notes.markdown", text: `Fixed.\n\n${text}` };
    return [...(both ? [doc] : []), { ...doc, view: "source" as const }];
  };
  f.deps.publishExecutor = (work) => {
    if (work.kind === "source" && work.parts && new TextDecoder().decode(work.source).includes("Earlier."))
      throw new WorkTimeout();
    return executeWork(work);
  };
  const first = PublishResponse.parse(await (await publish(entries("Earlier."))).json());
  expect(first.unrendered).toEqual([]);
  const legacy = (await view(first.reviewId, 1)).docs.at(-1);
  if (legacy?.kind !== "source") throw new Error("Missing source");
  expect(
    legacy.lines
      .flat()
      .map((t) => t.text)
      .join(""),
  ).toBe("Fixed.Earlier.");
  expect(legacy).not.toHaveProperty("changes");

  expect((await publish(entries("Later."))).status).toBe(200);
  const upgraded = await view(first.reviewId, 2);
  const rendered = upgraded.docs.find((doc) => doc.kind === "markdown");
  if (both) {
    const paragraph = rendered?.blocks.find((block) => block.text === "Later.");
    expect(upgraded.changedBlocks).toEqual([{ blockId: paragraph?.id, revision: 2 }]);
  } else expect(upgraded.changedBlocks).toEqual([]);
  expect(upgraded.docs.at(-1)).toHaveProperty("changes", both ? [{ start: 3, end: 3, revision: 2 }] : []);
  expect((await publish(entries("Later.\n\nNew."))).status).toBe(200);
  expect((await view(first.reviewId, 3)).docs.at(-1)).toHaveProperty("changes", [
    ...(both ? [{ start: 3, end: 3, revision: 2 }] : []),
    { start: 5, end: 5, revision: 3 },
  ]);
  expect(await importedChangeIds(first.reviewId)).toEqual([
    ...upgraded.changedBlocks.map(({ blockId }) => blockId),
    `doc-${await blockHash("notes.markdown")}-${await blockHash("New.")}`,
  ]);
});

it("an unknown divergent source leaves the rendered edit marked", async () => {
  const path = "guide.md";
  f.deps.publishExecutor = (work) => {
    if (work.kind === "source" && work.parts && new TextDecoder().decode(work.source) === "Unknown source.")
      throw new WorkTimeout();
    return executeWork(work);
  };
  const first = PublishResponse.parse(
    await (
      await publish([
        { path, text: "Unknown source.", view: "source" },
        { path, text: "Rendered." },
      ])
    ).json(),
  );
  expect(
    (
      await publish([
        { path, text: "Edited." },
        { path, view: "source", text: "New source." },
      ])
    ).status,
  ).toBe(200);
  const blockId = `doc-${await blockHash(path)}-${await blockHash("Edited.")}`;
  const revision = await view(first.reviewId, 2);
  expect(revision.changedBlocks).toEqual([{ blockId, revision: 2 }]);
  expect(revision.docs[1]).toHaveProperty("changes", []);
  expect(await importedChangeIds(first.reviewId)).toEqual([blockId]);
});

it("a source view added after a rendered edit shows the revision that changed the paragraph", async () => {
  const doc = { path: "guide.md", text: "Fixed.\n\nBefore." };
  const edited = { ...doc, text: "Fixed.\n\nAfter." };
  const first = PublishResponse.parse(await (await publish([doc])).json());
  expect((await publish([edited])).status).toBe(200);
  expect((await publish([{ ...edited, view: "source" }, edited])).status).toBe(200);
  const revision = await view(first.reviewId, 3);
  expect(revision.docs.map(({ kind }) => kind)).toEqual(["source", "markdown"]);
  expect(revision.docs[0]).toHaveProperty("changes", [{ start: 3, end: 3, revision: 2 }]);
  const rendered = revision.docs[1];
  if (rendered?.kind !== "markdown") throw new Error("Missing rendered document");
  expect(revision.changedBlocks).toEqual([{ blockId: rendered.blocks[1]?.id, revision: 2 }]);
});

it("marks the rendered edit while its divergent source stays unchanged", async () => {
  const source = { path: "guide.md", text: "Source only.", view: "source" as const };
  const first = PublishResponse.parse(await (await publish([{ path: source.path, text: "A" }, source])).json());
  expect((await publish([{ path: source.path, text: "B" }, source])).status).toBe(200);
  const revision = await view(first.reviewId, 2);
  expect(revision.docs[1]).toHaveProperty("changes", []);
  expect(revision.changedBlocks).toEqual([
    { blockId: `doc-${await blockHash(source.path)}-${await blockHash("B")}`, revision: 2 },
  ]);
  expect(await importedChangeIds(first.reviewId)).toEqual(revision.changedBlocks.map(({ blockId }) => blockId));
});

it.each(["A", "B"])("a source-only %s uses the previous divergent source B as its baseline", async (text) => {
  const path = "guide.md";
  const source = { path, view: "source" as const, text: "B" };
  const first = PublishResponse.parse(await (await publish([{ path, text: "A" }, source])).json());
  expect((await publish([{ ...source, text }])).status).toBe(200);
  const revision = await view(first.reviewId, 2);
  const ids = text === "A" ? [await changeId(path, text)] : [];
  expect(revision.docs[0]).toHaveProperty("changes", text === "A" ? [{ start: 1, end: 1, revision: 2 }] : []);
  expect(revision.changedBlocks).toEqual(ids.map((blockId) => ({ blockId, revision: 2 })));
  expect(await importedChangeIds(first.reviewId)).toEqual(ids);
});

it("records edits to two divergent source paths once each in publish and import", async () => {
  const paths = ["first.html", "second.html"];
  const entries = (source: string) =>
    paths.flatMap((path) => [
      { path, text: "<p>Edited</p><p>Rendered</p>" },
      { path, view: "source" as const, text: `<p>${source}</p>` },
    ]);
  const first = PublishResponse.parse(await (await publish(entries("Before"))).json());
  expect((await publish(entries("Edited"))).status).toBe(200);
  const ids = await Promise.all(paths.map((path) => changeId(path, "Edited", true)));
  const hub = await mailboxFixture();
  try {
    await importReview(hub, await exportReview(first.reviewId));
    for (const fixture of [f, hub]) {
      const revision = await view(first.reviewId, 2, fixture);
      expect(revision.changedBlocks).toEqual(ids.toSorted().map((blockId) => ({ blockId, revision: 2 })));
      for (const doc of revision.docs) {
        if (doc.kind === "html") expect(doc.changes).toEqual({ parts: 2, marks: [] });
        else expect(doc).toHaveProperty("changes", [{ start: 1, end: 1, revision: 2 }]);
      }
    }
  } finally {
    await hub.cleanup();
  }
});

it("marks a rendered paragraph repeated from the previous divergent source", async () => {
  const path = "guide.md";
  const first = PublishResponse.parse(
    await (
      await publish([
        { path, view: "source", text: "Other.\n\nRepeated." },
        { path, text: "First." },
      ])
    ).json(),
  );
  expect(
    (
      await publish([
        { path, text: "Repeated." },
        { path, view: "source", text: "New source." },
      ])
    ).status,
  ).toBe(200);
  const revision = await view(first.reviewId, 2);
  const blockId = await changeId(path, "Repeated.");
  const ids = [blockId, await changeId(path, "New source.", true)].sort();
  expect(revision.changedBlocks).toEqual(ids.map((blockId) => ({ blockId, revision: 2 })));
  expect(revision.docs[0]).toMatchObject({ kind: "markdown", blocks: [{ id: blockId }] });
  expect(revision.docs[1]).toHaveProperty("changes", [{ start: 1, end: 1, revision: 2 }]);
  expect((await importedChangeIds(first.reviewId)).sort()).toEqual(ids);
});

it("records both views of a new divergent path including repeated parts", async () => {
  const path = "added.html";
  const first = PublishResponse.parse(await (await publish([])).json());
  const text = "<p>Same</p>\n<p>Same</p>";
  expect(
    (
      await publish([
        { path, text },
        { path, view: "source", text: `${text}\n` },
      ])
    ).status,
  ).toBe(200);
  const revision = await view(first.reviewId, 2);
  const ids = (await Promise.all([changeId(path, "Same"), changeId(path, "Same", true)]))
    .flatMap((id) => [id, `${id}-2`])
    .sort();
  expect(revision.changedBlocks).toEqual(ids.map((blockId) => ({ blockId, revision: 2 })));
  expect(revision.docs[1]).toHaveProperty("changes", [{ start: 1, end: 2, revision: 2 }]);
  expect((await importedChangeIds(first.reviewId)).sort()).toEqual(ids);
});

it("restores window marks when a divergent source matches the rendered text again", async () => {
  const path = "guide.html";
  const entries = (rendered: string, source: string) => [
    { path, view: "source" as const, text: source },
    { path, text: rendered },
  ];
  const before = "<p>Fixed</p>\n<p>Before</p>\n<p>Stable</p>";
  const after = "<p>Fixed</p>\n<p>After</p>\n<p>Stable</p>";
  const first = PublishResponse.parse(await (await publish(entries(before, "<p>After</p>"))).json());
  expect((await publish(entries(after, "<p>After</p>\n<p>Fixed</p>"))).status).toBe(200);
  const divergent = await view(first.reviewId, 2);
  expect(divergent.docs[0]).toHaveProperty("changes", [{ start: 2, end: 2, revision: 2 }]);
  expect((await publish(entries(after, after))).status).toBe(200);
  const revision = await view(first.reviewId, 3);
  expect(revision.docs[0]).toHaveProperty("changes", [{ start: 2, end: 2, revision: 2 }]);
  expect(revision.docs[1]).toHaveProperty("changes", { parts: 3, marks: [{ index: 1, revision: 2 }] });
  const ids = [await changeId(path, "After"), await changeId(path, "Fixed", true)].sort();
  expect(revision.changedBlocks).toEqual(ids.map((blockId) => ({ blockId, revision: 2 })));
  expect((await publish(entries(after, `${after}\n`))).status).toBe(200);
  const apart = await view(first.reviewId, 4);
  expect(apart.docs[0]).toHaveProperty("changes", [{ start: 1, end: 1, revision: 2 }]);
  expect(apart.changedBlocks).toEqual(revision.changedBlocks);
  expect((await importedChangeIds(first.reviewId)).sort()).toEqual(ids);
});

it.each(["guide.md", "guide.html"])(
  "adding a rendered twin to source-only %s leaves both views unmarked",
  async (path) => {
    const doc = { path, text: path.endsWith(".md") ? "Same" : "<p>Same</p>" };
    const source = { ...doc, view: "source" as const };
    const first = PublishResponse.parse(await (await publish([source])).json());
    expect((await publish([source, doc])).status).toBe(200);
    const revision = await view(first.reviewId, 2);
    expect(revision.docs[0]).toHaveProperty("changes", []);
    expect(revision.changedBlocks).toEqual([]);
    if (path.endsWith(".html")) expect(revision.docs[1]).toHaveProperty("changes", { parts: 1, marks: [] });
    expect(await importedChangeIds(first.reviewId)).toEqual([]);
  },
);

it.each([
  { name: "source only", twin: false, previousSource: false },
  { name: "with a rendered twin", twin: true, previousSource: false },
  { name: "with a previous source view", twin: true, previousSource: true },
])("publish and import compare source after HTML without parts ($name)", async ({ twin, previousSource }) => {
  const path = "guide.html";
  const before = { path, text: "<p>Original HTML</p>" };
  const after = { path, text: "<p>Edited</p>" };
  f.deps.publishExecutor = (work) => {
    if (work.kind === "doc-metadata" && work.format === "html" && new TextDecoder().decode(work.bytes) === before.text)
      throw new WorkTimeout();
    return executeWork(work);
  };
  const earlier = previousSource ? [{ path, view: "source" as const, text: "<p>Original source</p>" }] : [];
  const first = PublishResponse.parse(await (await publish([...earlier, before])).json());
  const htmlRows = await f.db.read((q) =>
    q
      .select({ parts: files.parts })
      .from(files)
      .where(and(eq(files.ownerId, f.ownerId), eq(files.path, path), eq(files.mediaType, "text/html"))),
  );
  expect(htmlRows).toEqual([{ parts: null }]);
  expect((await publish([...(twin ? [after] : []), { ...after, view: "source" }])).status).toBe(200);
  const revision = await view(first.reviewId, 2);
  expect(revision.docs.find((doc) => doc.kind === "source")).toHaveProperty("changes", []);
  if (twin) expect(revision.docs.find((doc) => doc.kind === "html")).toHaveProperty("changes", { parts: 1, marks: [] });
  expect(revision.changedBlocks).toEqual([]);
  expect(await importedChangeIds(first.reviewId)).toEqual([]);
});

it("keeps an unchanged paragraph between changed footnotes outside the source marks", async () => {
  const entries = (word: string) => [
    {
      path: "notes.md",
      view: "source" as const,
      text: `Read both[^a][^b].\n\n[^a]: First ${word}.\n\nFixed paragraph.\n\n[^b]: Second ${word}.`,
    },
  ];
  const first = PublishResponse.parse(await (await publish(entries("before"))).json());
  expect((await publish(entries("after"))).status).toBe(200);
  expect((await view(first.reviewId, 2)).docs[0]).toHaveProperty("changes", [
    { start: 3, end: 3, revision: 2 },
    { start: 7, end: 7, revision: 2 },
  ]);
});

it("keeps identities for both source paths when the published bytes are shared", async () => {
  const entries = (text: string) => ["a.md", "b.md"].map((path) => ({ path, text, view: "source" as const }));
  const first = PublishResponse.parse(await (await publish(entries("Fixed.\n\nBefore."))).json());
  expect((await publish(entries("Fixed.\n\nAfter."))).status).toBe(200);
  const revision = await view(first.reviewId, 2);
  const suffix = await blockHash("After.");
  const ids = await Promise.all(["a.md", "b.md"].map(async (path) => `doc-${await blockHash(path)}-${suffix}`));
  expect(revision.changedBlocks).toEqual(ids.sort().map((blockId) => ({ blockId, revision: 2 })));
  for (const doc of revision.docs) expect(doc).toHaveProperty("changes", [{ start: 3, end: 3, revision: 2 }]);
  expect((await publish([])).status).toBe(200);
  expect((await view(first.reviewId, 3)).changedBlocks).toEqual(revision.changedBlocks);
});

it("joins sibling HTML marks across a blank line and keeps the inner revision on nested lines", async () => {
  const entries = (parent: string, child: string, sibling: string) => [
    {
      path: "page.htm",
      view: "source" as const,
      text: `<section>${parent}\n<p>${child}\ncontinued</p>\n</section>\n<p>Fixed</p>\n<p>${sibling}</p>\n\n<p>${sibling} again</p>`,
    },
  ];
  const first = PublishResponse.parse(await (await publish(entries("Outer", "Inner", "First"))).json());
  expect((await publish(entries("Outer", "Edited", "Second"))).status).toBe(200);
  expect((await view(first.reviewId, 2)).docs[0]).toHaveProperty("changes", [
    { start: 2, end: 3, revision: 2 },
    { start: 6, end: 8, revision: 2 },
  ]);
  expect((await publish(entries("Updated", "Edited", "Second"))).status).toBe(200);
  expect((await view(first.reviewId, 3)).docs[0]).toHaveProperty("changes", [
    { start: 1, end: 1, revision: 3 },
    { start: 2, end: 3, revision: 2 },
    { start: 4, end: 4, revision: 3 },
    { start: 6, end: 8, revision: 2 },
  ]);
  const response = await f.request(`/reviews/${first.reviewId}/revisions/3`, "GET");
  expect(await response.json()).not.toHaveProperty("docs.0.parts");
});

it.each([
  { name: "middle paragraph", html: "<p>First</p><p>Before\ncontinued</p><p>Last</p>", index: 1 },
  { name: "parent list item", html: "<ul><li>Before<ul><li>First</li>\n<li>Last</li></ul></li></ul>", index: 0 },
  { name: "parent div", html: "<div>Before<p>First</p>\n<p>Last</p></div>", index: 0 },
])("a changed $name marks both lines it shares with shorter unchanged parts", async ({ html, index }) => {
  const entries = (text: string) => {
    const doc = { path: "page.html", text };
    return [doc, { ...doc, view: "source" as const }];
  };
  const first = PublishResponse.parse(await (await publish(entries(html))).json());
  expect((await publish(entries(html.replace("Before", "After")))).status).toBe(200);
  const revision = await view(first.reviewId, 2);
  expect(revision.docs[0]).toHaveProperty("changes", { parts: 3, marks: [{ index, revision: 2 }] });
  expect(revision.docs[1]).toHaveProperty("changes", [{ start: 1, end: 2, revision: 2 }]);
});
it.each([new Uint8Array([255]), new Uint8Array([97, 0])])("refuses non-text stored bytes", async (text) => {
  const response = await publish([{ path: "sample.ts", text }]);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: { code: "invalid_request", message: "The request is invalid." } });
});
it("never exposes source HTML through the content route or navigable doc links", async () => {
  const text = '<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n<a href="javascript:alert(1)">link</a>';
  const response = await publish([{ path: "sample.html", view: "source", text }]);
  expect(response.status).toBe(200);
  const result = PublishResponse.parse(await response.json());
  const revision = await view(result.reviewId, 1);
  const doc = revision.docs[0];
  if (doc?.kind !== "source") throw new Error("missing source HTML");
  expect(doc).not.toHaveProperty("contentUrl");
  expect(doc.lines.map((line) => line.map((token) => token.text).join("")).join("\n")).toBe(text);
  expect(
    revision.writeup.sections
      .flatMap((s) => s.blocks)
      .map((b) => b.html)
      .join(""),
  ).not.toContain("href=");
  const row = await f.db.read((q) =>
    q
      .select()
      .from(revisions)
      .where(and(eq(revisions.ownerId, f.ownerId), eq(revisions.reviewId, result.reviewId)))
      .get(),
  );
  const url = `/content/${row?.contentKey}${revision.files[0]?.id.replaceAll("-", "")}/sample.html`;
  expect((await f.app.request(`http://127.0.0.1:3636${url}`, { headers: { Host: "127.0.0.1:3636" } })).status).toBe(
    404,
  );
});
it.each([false, true])("carries source lines across insertion and deletion (BOM + CRLF: %s)", async (bomCrlf) => {
  const encode = (text: string) => (bomCrlf ? `\uFEFF${text.replaceAll("\n", "\r\n")}` : text);
  const first = PublishResponse.parse(
    await (await publish([{ path: "sample.ts", text: encode("before\nselected\nafter\n") }])).json(),
  );
  const target = {
    kind: "source-lines",
    path: "sample.ts",
    start: 2,
    end: 2,
    lines: ["selected"],
    before: ["before"],
    after: ["after"],
  };
  const response = await f.request(`/reviews/${first.reviewId}/threads`, "POST", {
    revision: 1,
    target,
    body: "Explain this line.",
  });
  expect(response.status).toBe(201);
  ThreadCreated.parse(await response.json());
  const invalid = await f.request(`/reviews/${first.reviewId}/threads`, "POST", {
    revision: 1,
    target: { ...target, path: "absent.ts" },
    body: "Invalid",
  });
  expect(invalid.status).toBe(400);
  expect((await publish([{ path: "sample.ts", text: encode("insert\nbefore\nselected\nafter\n") }])).status).toBe(200);
  expect((await view(first.reviewId, 2)).threads[0]?.placement).toEqual({
    status: "placed",
    location: { kind: "source-lines", path: "sample.ts", start: 3, end: 3 },
  });
  expect((await publish([{ path: "sample.ts", text: encode("insert\nbefore\nafter\n") }])).status).toBe(200);
  expect((await view(first.reviewId, 3)).threads[0]?.placement).toEqual({ status: "unplaced", reason: "lines-gone" });
});

it("export/import round-trips divergent source marks and a source-lines thread across revisions", async () => {
  const first = PublishResponse.parse(
    await (
      await publish([
        { path: "notes.md", text: "# Title\nEarlier rendered text.\n" },
        { path: "notes.md", view: "source", text: "# Title\nselected\n" },
        { path: "extra.md", view: "source", text: "Keep.\n\nBefore." },
      ])
    ).json(),
  );
  const response = await f.request(`/reviews/${first.reviewId}/threads`, "POST", {
    revision: 1,
    target: {
      kind: "source-lines",
      path: "notes.md",
      start: 2,
      end: 2,
      lines: ["selected"],
      before: ["# Title"],
      after: [],
    },
    body: "Keep this line.",
  });
  expect(response.status).toBe(201);
  expect(
    (
      await publish([
        { path: "notes.md", text: "# Title\nselected\n" },
        { path: "notes.md", view: "source", text: "# Title\ninserted\nselected\n" },
        { path: "extra.md", view: "source", text: "Keep.\n\nAfter." },
      ])
    ).status,
  ).toBe(200);
  const exported = await exportReview(first.reviewId);
  expect(exported.bundle.files.map((row) => row.view)).toEqual([
    undefined,
    "source",
    "source",
    undefined,
    "source",
    "source",
  ]);
  const hub = await mailboxFixture();
  try {
    await importReview(hub, exported);
    const revision = await view(first.reviewId, 2, hub);
    expect(revision.docs.map((doc) => doc.kind)).toEqual(["markdown", "source", "source"]);
    const rendered = revision.docs[0];
    if (rendered?.kind !== "markdown") throw new Error("Missing rendered document");
    const paragraph = rendered.blocks.find((block) => block.text === "selected");
    expect(paragraph).toBeDefined();
    expect(revision.changedBlocks).toContainEqual({ blockId: paragraph?.id, revision: 2 });
    expect(revision.docs[1]).toHaveProperty("changes", [{ start: 2, end: 3, revision: 2 }]);
    const original = await view(first.reviewId, 2);
    expect(revision.changedBlocks).toEqual(original.changedBlocks);
    expect(revision.docs.filter((doc) => doc.kind === "source")).toEqual(
      original.docs.filter((doc) => doc.kind === "source"),
    );
    expect(revision.docs[2]).toHaveProperty("changes", [{ start: 3, end: 3, revision: 2 }]);
    expect(revision.files.map((file) => file.view)).toEqual([undefined, "source", "source"]);
    expect(revision.threads[0]?.target.kind).toBe("source-lines");
    expect(revision.threads[0]?.placement).toEqual({
      status: "placed",
      location: { kind: "source-lines", path: "notes.md", start: 3, end: 3 },
    });
  } finally {
    await hub.cleanup();
  }
});

it.each(["failure", "timeout"])("a source render %s leaves a publishable, unrendered source doc", async (reason) => {
  f.deps.publishExecutor = async (work) => {
    if (work.kind === "source")
      throw reason === "timeout" ? new WorkTimeout() : new Error("Synthetic rendering failure");
    return executeWork(work);
  };
  const result = PublishResponse.parse(await (await publish([{ path: "sample.ts", text: "const n = 1;" }])).json());
  expect(result.unrendered).toEqual(["sample.ts"]);
  expect((await view(result.reviewId, 1)).docs).toEqual([
    { path: "sample.ts", kind: "source", title: "sample.ts", language: "text", lines: [], unrendered: true },
  ]);
});

it("refuses a source file above the Markdown byte limit before rendering", async () => {
  const response = await publish([
    { path: "sample.html", view: "source", text: "x".repeat(LIMITS.markdownDocBytes + 1) },
  ]);
  expect(response.status).toBe(413);
});

it("keeps HTML metadata and navigation when a source view of the same path comes first", async () => {
  const response = await publish([
    { path: "sample.html", view: "source", text: "<title>Raw title</title>" },
    { path: "sample.html", text: "<title>Rendered title</title><h2>Section</h2>" },
  ]);
  expect(response.status).toBe(200);
  const result = PublishResponse.parse(await response.json());
  const revision = await view(result.reviewId, 1);
  expect(revision.docs[0]).toMatchObject({ kind: "source", title: "sample.html" });
  expect(revision.docs[1]).toMatchObject({
    kind: "html",
    title: "Rendered title",
    headings: [{ level: 2, text: "Section" }],
  });
  expect(
    revision.writeup.sections
      .flatMap((s) => s.blocks)
      .map((b) => b.html)
      .join(""),
  ).toContain('href="?tab=docs&#x26;doc=sample.html"');
  expect(revision.files.map((file) => file.mediaType)).toEqual(["text/plain", "text/html"]);
});

it.each(["lines", "bytes"])(
  "source %s budget counts aliases per row and leaves empty docs rendered",
  async (budget) => {
    const text =
      budget === "lines" ? "\n".repeat(LIMITS.sourceLinesPerRevision / 2) : "é".repeat(LIMITS.markdownDocBytes / 2);
    const aliases = budget === "lines" ? 2 : LIMITS.sourceBytesPerRevision / LIMITS.markdownDocBytes;
    const execute = vi.fn(executeWork);
    f.deps.publishExecutor = execute;
    const response = await publish([
      ...Array.from({ length: aliases }, (_, i) => ({ path: `alias-${i}.txt`, text })),
      { path: "extra.txt", text: "x" },
      { path: "empty.txt", text: "" },
    ]);
    expect(response.status).toBe(200);
    const result = PublishResponse.parse(await response.json());
    expect(result.unrendered).toEqual(["extra.txt"]);
    expect(execute.mock.calls.filter(([work]) => work.kind === "source")).toHaveLength(2);
    const docs = (await view(result.reviewId, 1)).docs;
    for (const doc of docs.slice(0, aliases)) expect(doc).not.toHaveProperty("unrendered");
    expect(docs[aliases]).toEqual({
      path: "extra.txt",
      kind: "source",
      title: "extra.txt",
      language: "text",
      lines: [],
      unrendered: true,
    });
    expect(docs[aliases + 1]).toEqual({
      path: "empty.txt",
      kind: "source",
      title: "empty.txt",
      language: "text",
      lines: [],
    });
  },
);

it.each(["missing", "json", "schema", "extra fields"])(
  "source revision views validate stored content: %s",
  async (mode) => {
    const result = PublishResponse.parse(await (await publish([{ path: "sample.txt", text: "hello" }])).json());
    const data =
      mode === "json"
        ? "{"
        : JSON.stringify({
            language: "text",
            lines: [[{ text: "hello", ...(mode === "schema" ? { light: "red; color: red" } : {}) }]],
            path: "other.html",
            kind: "html",
            contentUrl: "https://example.test/",
            unrendered: true,
          });
    const blob = await f.deps.blobs.put(f.ownerId, Buffer.from(data), "application/json");
    if (mode === "missing") {
      const get = f.deps.blobs.get.bind(f.deps.blobs);
      vi.spyOn(f.deps.blobs, "get").mockImplementation(async (owner, hash, scope) =>
        hash === blob ? null : get(owner, hash, scope),
      );
    }
    await f.db.query((q) =>
      q
        .update(files)
        .set({ renderedBlob: blob })
        .where(and(eq(files.ownerId, f.ownerId), eq(files.path, "sample.txt"))),
    );
    const response = await f.request(`/reviews/${result.reviewId}/revisions/1`, "GET");
    expect(response.status).toBe(200);
    const raw = await response.json();
    expect(raw).toHaveProperty("docs", [
      {
        path: "sample.txt",
        kind: "source",
        title: "sample.txt",
        language: "text",
        lines: mode === "extra fields" ? [[{ text: "hello" }]] : [],
        ...(mode === "extra fields" ? {} : { unrendered: true }),
      },
    ]);
    RevisionView.parse(raw);
  },
);
