import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import {
  ImportBundle,
  importPublishInput,
  importRowCount,
  indexImportBundle,
  LIMITS,
  MachineRegistration,
  NEEDS_YOU_OPTIONS,
  NEEDS_YOU_PATH,
  type PublishMeta,
  PublishRequest,
} from "./index.ts";

function bundle() {
  const reviewId = randomUUID(),
    revisionId = randomUUID(),
    threadId = randomUUID();
  const time = "2026-01-01T00:00:00.000Z";
  return {
    review: {
      id: reviewId,
      originInstanceId: randomUUID(),
      reviewKey: "a".repeat(64),
      repo: null,
      branch: null,
      title: "Synthetic",
      state: "open",
      approvedRevision: null,
      createdAt: time,
      updatedAt: time,
    },
    revisions: [
      { id: revisionId, reviewId, seq: 1, base: null, head: null, main: null, writeupEmpty: true, createdAt: time },
    ],
    topics: [],
    files: [],
    docAssets: [],
    changedBlocks: [],
    sends: [],
    deliveries: [],
    writeups: [{ id: randomUUID(), revisionId, sourceBlob: "b".repeat(64), renderedBlob: "c".repeat(64) }],
    threads: [
      {
        id: threadId,
        reviewId,
        target: { kind: "review" },
        state: "open",
        createdRevisionId: revisionId,
        createdAt: time,
        updatedAt: time,
      },
    ],
    placements: [
      { reviewId, threadId, revisionId, status: "placed", location: { kind: "review" }, reason: null, carried: null },
    ],
    comments: [
      {
        id: randomUUID(),
        reviewId,
        threadId,
        author: "user",
        body: "Synthetic feedback",
        outcome: null,
        sendId: null,
        createdAt: time,
        updatedAt: time,
      },
    ],
  };
}
test.each(["oldHash", "newHash"])("bundle files preserve %s only on flagged diffs", (key) => {
  const input = bundle();
  const hash = "d".repeat(64);
  const file = {
    id: randomUUID(),
    revisionId: input.revisions[0]?.id,
    ord: 0,
    path: "a.dat",
    oldPath: null,
    role: "diff",
    status: "modified",
    topicSlug: null,
    parentDocId: null,
    oldBlob: null,
    newBlob: null,
    renderedBlob: null,
    flag: null,
  };
  const parse = (fields: object) => ImportBundle.safeParse({ ...input, files: [{ ...file, ...fields }] });
  for (const flag of ["binary", "oversized"])
    expect(parse({ flag, [key]: hash }).data?.files[0]).toHaveProperty(key, hash);
  for (const role of ["doc", "asset", "diff"]) expect(parse({ role, [key]: hash }).success).toBe(false);
  expect(parse({ role: "asset", flag: "binary", [key]: hash }).success).toBe(false);
  expect(parse({ [key]: null }).success).toBe(true);
});

test("bundle contributor ids refer to a unique contributor of this review, without grant or token data", () => {
  const rows = bundle();
  const legacy = ImportBundle.parse(rows);
  expect(legacy.contributors).toBeUndefined();
  const contributor = {
    id: randomUUID(),
    reviewId: rows.review.id,
    name: "Synthetic machine",
    label: "Routing",
    createdAt: rows.review.createdAt,
  };
  const comment = { ...rows.comments[0], author: "contributor", contributorId: contributor.id };
  const input = {
    ...rows,
    contributors: [{ ...contributor, tokenId: randomUUID(), grantId: randomUUID() }],
    comments: [comment],
  };
  const parsed = ImportBundle.parse(input);
  expect(parsed.contributors).toEqual([contributor]);
  expect(parsed.comments).toEqual([comment]);
  expect(importRowCount(parsed)).toBe(importRowCount(legacy) + 1);
  for (const contributors of [
    undefined,
    [],
    [{ ...contributor, id: randomUUID() }],
    [contributor, contributor],
    [contributor, { ...contributor, id: rows.review.id }],
    [{ ...contributor, reviewId: randomUUID() }],
    [{ ...contributor, label: " Routing" }],
  ])
    expect(ImportBundle.safeParse({ ...input, contributors }).success).toBe(false);
  for (const patch of [
    { contributorId: undefined },
    { author: "user" },
    { author: "agent", outcome: "held" },
    { outcome: "held" },
    { answer: { fingerprint: "e".repeat(64), choices: [] } },
    { sendId: randomUUID() },
  ])
    expect(ImportBundle.shape.comments.safeParse([{ ...comment, ...patch }]).success).toBe(false);
});

test("an import revision marks Needs you questions with true or omits the flag", () => {
  const input = bundle();
  const revision = input.revisions[0];
  const marked = { ...revision, needsYouQuestions: true };
  expect(ImportBundle.parse(input).revisions).toEqual(input.revisions);
  expect(ImportBundle.parse({ ...input, revisions: [marked] }).revisions).toEqual([marked]);
  for (const needsYouQuestions of [false, 1, "true", null])
    expect(ImportBundle.safeParse({ ...input, revisions: [{ ...revision, needsYouQuestions }] }).success).toBe(false);
});

test("an approval requires one choice without a note or dropped choices on a flagged row", () => {
  const input = bundle();
  const revision = input.revisions[0];
  if (!revision) throw new Error("Missing revision");
  const target = { kind: "question", questionId: "row", path: NEEDS_YOU_PATH };
  const approval = {
    id: randomUUID(),
    reviewId: revision.reviewId,
    revisionId: revision.id,
    kind: "approve",
    instruction: null,
    mode: null,
    setAsideAt: null,
    deliveryId: null,
    createdAt: revision.createdAt,
  };
  const answer = { fingerprint: "a".repeat(64), choices: [NEEDS_YOU_OPTIONS[0]] };
  const comment = { ...input.comments[0], body: "", answer, sendId: approval.id };
  const row = {
    ...input,
    revisions: [{ ...revision, needsYouQuestions: true }],
    threads: [{ ...input.threads[0], target }],
    comments: [comment],
    sends: [approval],
  };
  expect(ImportBundle.parse(row).comments).toEqual([comment]);
  const shown = { ...approval, optionsShown: true };
  expect(ImportBundle.parse({ ...row, sends: [shown] }).sends).toEqual([shown]);
  const go = { ...approval, kind: "go", mode: "fix-clear" };
  for (const send of [approval, go])
    expect(ImportBundle.shape.sends.parse([{ ...send, optionsShown: null }])).toEqual([
      { ...send, optionsShown: null },
    ]);
  expect(ImportBundle.shape.sends.safeParse([{ ...go, optionsShown: true }]).success).toBe(false);
  const option = { ...comment, answer: { ...answer, choices: [{ id: "two", label: "Two" }] } };
  expect(ImportBundle.parse({ ...row, comments: [option] }).comments).toEqual([option]);
  const file = {
    id: randomUUID(),
    revisionId: revision.id,
    ord: 0,
    path: "set.json",
    role: "questions",
    newBlob: "c".repeat(64),
    oldBlob: null,
    oldPath: null,
    parentDocId: null,
    renderedBlob: null,
    status: null,
    topicSlug: null,
    flag: null,
  };
  const fileThread = { ...row.threads[0], target: { ...target, path: file.path } };
  const mixed = { ...row, files: [file], threads: [fileThread] };
  expect(ImportBundle.safeParse({ ...mixed, comments: [{ ...comment, sendId: null }] }).success).toBe(true);
  expect(ImportBundle.safeParse(mixed).success).toBe(false);
  for (const patch of [
    { revisions: input.revisions },
    { revisions: input.revisions, comments: [{ ...comment, sendId: null }] },
    { comments: [{ ...comment, body: "Check first." }] },
    { comments: [{ ...comment, answer: { ...answer, choices: NEEDS_YOU_OPTIONS } }] },
    { comments: [{ ...comment, answer: { ...answer, dropped: [NEEDS_YOU_OPTIONS[1]] } }] },
    { threads: input.threads, comments: [{ ...input.comments[0], sendId: approval.id }] },
    { sends: [] },
  ])
    expect(ImportBundle.safeParse({ ...row, ...patch }).success).toBe(false);
});

test("attach carries question answers with their fingerprint and keeps questions out of the doc index", () => {
  const bundleRows = bundle();
  const baseThread = bundleRows.threads[0];
  if (!baseThread) throw new Error("Missing fixture thread");
  const file = {
    id: randomUUID(),
    revisionId: baseThread.createdRevisionId,
    ord: 0,
    path: "round.html",
    oldPath: null,
    role: "questions",
    status: null,
    topicSlug: null,
    parentDocId: null,
    oldBlob: null,
    newBlob: "c".repeat(64),
    renderedBlob: "d".repeat(64),
    flag: null,
  };
  const doc = { ...file, id: randomUUID(), ord: 1, role: "doc" };
  const thread = { ...baseThread, target: { kind: "question", path: file.path, questionId: "format" } };
  const answer = { fingerprint: "e".repeat(64), choices: [], dropped: [{ id: "tsv", label: "TSV" }] };
  const comment = { ...bundleRows.comments[0], body: "", answer };
  const input = { ...bundleRows, threads: [thread], comments: [comment], files: [doc, file] };
  const parsed = ImportBundle.parse(input);
  expect(parsed.files.find(({ role }) => role === "questions")).toMatchObject(file);
  expect(parsed.comments[0]?.answer).toEqual(answer);
  const revision = indexImportBundle(parsed).revisions.get(file.revisionId);
  expect(revision?.docPaths.get(file.path)?.id).toBe(doc.id);
  expect(revision?.questionPaths.get(file.path)?.id).toBe(file.id);
  const writeup = { overview: "", tldr: "", decisions: null, topics: {} };
  expect(PublishRequest.parse(importPublishInput(parsed, file.revisionId, writeup)).files[0]?.role).toBe("questions");
  const duplicate = { ...thread, id: randomUUID(), questionId: "another" };
  expect(ImportBundle.safeParse({ ...input, threads: [thread, duplicate] }).error?.issues).toContainEqual(
    expect.objectContaining({ message: "duplicate question thread" }),
  );
  for (const patch of [
    { files: [doc] },
    { files: [doc, file, { ...file, path: "another.json", ord: 2, id: randomUUID() }] },
    { threads: [baseThread] },
    { comments: [{ ...comment, answer: undefined }] },
    { comments: [{ ...comment, answer: { choices: answer.choices } }] },
    { comments: [{ ...comment, author: "agent", outcome: "held" }] },
  ])
    expect(ImportBundle.safeParse({ ...input, ...patch }).success).toBe(false);
});

test("machine registration uses exactly one normalized credential and a bounded UUID identity", () => {
  const instance = { id: randomUUID(), name: "Synthetic" };
  expect(MachineRegistration.parse({ instance, code: "oIl0-abcd" })).toEqual({ instance, code: "0110ABCD" });
  for (const input of [
    { instance },
    { instance, code: "00000000", secret: `emp_${"A".repeat(43)}` },
    { instance: { ...instance, id: "bad" }, code: "00000000" },
    { instance: { ...instance, name: "" }, code: "00000000" },
    { instance: { ...instance, name: "x".repeat(201) }, code: "00000000" },
  ])
    expect(MachineRegistration.safeParse(input).success).toBe(false);
});
test("bundle strips authority and capability fields while preserving row identity", () => {
  const input = bundle();
  const result = ImportBundle.parse({
    ...input,
    review: { ...input.review, ownerId: randomUUID(), movedTo: "https://hub.example" },
    revisions: input.revisions.map((r) => ({ ...r, contentKey: "A".repeat(43) })),
  });
  const { placements: _placements, changedBlocks: _changedBlocks, ...expected } = input;
  expect(result).toEqual(expected);
});

test("import accepts optional agent tag names and budgets a name and assignment for each", () => {
  const legacy = ImportBundle.parse(bundle());
  expect(legacy).not.toHaveProperty("agentTags");
  const names = Array.from({ length: LIMITS.agentItemTags }, (_, i) => `Tag ${i}`);
  const parsed = ImportBundle.parse({ ...legacy, agentTags: names.map((name) => ` ${name} `) });
  expect(parsed.agentTags).toEqual(names);
  expect(importRowCount(parsed)).toBe(importRowCount(legacy) + 2 * names.length);
  for (const agentTags of [
    [...names, "One more"],
    [" Straße ", "STRASSE"],
    ["<invalid>"],
    [{ name: "Evening", addedBy: "reviewer" }],
    { add: ["Evening"], addedBy: "reviewer" },
  ])
    expect(ImportBundle.safeParse({ ...legacy, agentTags }).success).toBe(false);
});

test("optional diff image rows count toward the import budget and reference unique diff sides", () => {
  const input = bundle();
  const file = {
    id: randomUUID(),
    revisionId: input.revisions[0]?.id,
    path: "a.png",
    oldPath: null,
    role: "diff",
    status: "modified",
    topicSlug: null,
    ord: 0,
    oldBlob: null,
    newBlob: null,
    renderedBlob: null,
    flag: "binary",
    parentDocId: null,
  };
  const old = { fileId: file.id, side: "old", blob: "a".repeat(64), flag: null };
  const next = { fileId: file.id, side: "new", blob: null, flag: "oversized" };
  const legacy = ImportBundle.parse({ ...input, files: [file] });
  expect(legacy.diffImages).toBeUndefined();
  const parsed = ImportBundle.parse({ ...legacy, diffImages: [old, next] });
  expect(parsed.diffImages).toEqual([old, next]);
  expect(importRowCount(parsed)).toBe(importRowCount(legacy) + 2);
  for (const rows of [
    [old, old],
    [{ ...old, blob: null }],
    [{ ...next, blob: old.blob }],
    [{ ...old, fileId: randomUUID() }],
  ])
    expect(ImportBundle.safeParse({ ...legacy, diffImages: rows }).success).toBe(false);
  expect(ImportBundle.safeParse({ ...parsed, files: [{ ...file, role: "asset" }] }).success).toBe(false);
});

test("bundle intent review can name another review but never itself", () => {
  const input = bundle();
  const intentReviewId = randomUUID();
  expect(ImportBundle.parse({ ...input, review: { ...input.review, intentReviewId } }).review.intentReviewId).toBe(
    intentReviewId,
  );
  const result = ImportBundle.safeParse({
    ...input,
    review: { ...input.review, intentReviewId: input.review.id },
  });
  expect(result.success).toBe(false);
  expect(result.error?.issues).toEqual([
    { code: "custom", message: "a review cannot be its own intent review", path: [] },
  ]);
});

test("bundle project is optional, nullable and bounded without adding import rows", () => {
  const input = ImportBundle.parse(bundle());
  expect(input.review).not.toHaveProperty("project");
  for (const project of [null, "Orchard", "x".repeat(200)]) {
    const parsed = ImportBundle.parse({ ...input, review: { ...input.review, project } });
    expect(parsed.review.project).toBe(project);
    expect(importRowCount(parsed)).toBe(importRowCount(input));
  }
  for (const project of ["", "x".repeat(201)])
    expect(ImportBundle.safeParse({ ...input, review: { ...input.review, project } }).success).toBe(false);
});

test("bundle binnedAt is optional and nullable; older bundles parse as not binned", () => {
  const input = ImportBundle.parse(bundle());
  expect(input.review).not.toHaveProperty("binnedAt");
  for (const binnedAt of [null, "2026-11-04T10:00:00.000Z"])
    expect(ImportBundle.parse({ ...input, review: { ...input.review, binnedAt } }).review.binnedAt).toBe(binnedAt);
  expect(ImportBundle.safeParse({ ...input, review: { ...input.review, binnedAt: "soon" } }).success).toBe(false);
});

test("import strips heading declarations while preserving a doc title", () => {
  const input = bundle();
  const file = {
    id: randomUUID(),
    revisionId: input.revisions[0]?.id,
    path: "doc.md",
    oldPath: null,
    role: "doc",
    status: null,
    topicSlug: null,
    ord: 0,
    oldBlob: null,
    newBlob: "a".repeat(64),
    renderedBlob: null,
    title: "Named",
    headings: [{ level: 2, text: "Forged", id: "thread-foreign" }],
    flag: null,
    parentDocId: null,
  };
  const result = ImportBundle.parse({ ...input, files: [file] });
  expect(result.files[0]).not.toHaveProperty("headings");
  expect(result.files[0]?.title).toBe("Named");
});

test("import preserves optional, nullable HTML appearance fields and rejects unknown values", () => {
  const input = bundle();
  const file = {
    id: randomUUID(),
    revisionId: input.revisions[0]?.id,
    path: "doc.html",
    oldPath: null,
    role: "doc",
    status: null,
    topicSlug: null,
    ord: 0,
    oldBlob: null,
    newBlob: "a".repeat(64),
    renderedBlob: null,
    flag: null,
    parentDocId: null,
  };
  expect(ImportBundle.parse({ ...input, files: [file] }).files[0]).toEqual(file);
  for (const look of ["recense", "custom", null]) {
    const withLook = { ...file, look };
    expect(ImportBundle.parse({ ...input, files: [withLook] }).files[0]).toEqual(withLook);
    for (const colorScheme of ["light", null]) {
      const withBoth = { ...withLook, colorScheme };
      expect(ImportBundle.parse({ ...input, files: [withBoth] }).files[0]).toEqual(withBoth);
    }
  }
  // A bundle from an instance before the rename says `emend`; the hub stores `recense`.
  expect(ImportBundle.parse({ ...input, files: [{ ...file, look: "emend" }] }).files[0]).toEqual({
    ...file,
    look: "recense",
  });
  for (const colorScheme of ["light", null]) {
    const withScheme = { ...file, colorScheme };
    expect(ImportBundle.parse({ ...input, files: [withScheme] }).files[0]).toEqual(withScheme);
  }
  for (const appearance of [
    { look: "other" },
    { look: "RECENSE" },
    { look: false },
    { colorScheme: "dark" },
    { colorScheme: "auto" },
    { colorScheme: "LIGHT" },
    { colorScheme: 1 },
  ])
    expect(ImportBundle.safeParse({ ...input, files: [{ ...file, ...appearance }] }).success).toBe(false);
});

test("imported notes keep ids and order, count as rows and reject foreign files, duplicate refs and ordinals", () => {
  const input = bundle();
  const file = {
    id: randomUUID(),
    revisionId: input.revisions[0]?.id,
    path: "a.ts",
    oldPath: null,
    role: "diff",
    status: "added",
    topicSlug: null,
    ord: 0,
    oldBlob: null,
    newBlob: "a".repeat(64),
    renderedBlob: null,
    flag: null,
    parentDocId: null,
  };
  const note = {
    id: randomUUID(),
    fileId: file.id,
    ord: 0,
    side: "new",
    start: 1,
    end: 1,
    summary: "Decision",
    ref: "A",
  };
  const plain = ImportBundle.parse({ ...input, files: [file] });
  const withNotes = { ...plain, agentNotes: [note] };
  expect(ImportBundle.parse(withNotes).agentNotes).toEqual([note]);
  expect(importRowCount(ImportBundle.parse(withNotes))).toBe(importRowCount(plain) + 1);
  for (const changed of [
    { agentNotes: [{ ...note, fileId: randomUUID() }] },
    { agentNotes: [{ ...note, id: file.id }] },
    { agentNotes: [note, { ...note, id: randomUUID(), ord: 1 }] },
    { agentNotes: [note, { ...note, id: randomUUID(), ref: "B" }] },
    { files: [{ ...file, role: "doc" }] },
    { agentNotes: Array.from({ length: 9 }, (_, i) => ({ ...note, id: randomUUID(), ord: i, ref: undefined })) },
  ])
    expect(ImportBundle.safeParse({ ...withNotes, ...changed }).success).toBe(false);
});
test.each(["duplicate id", "invalid id", "comment reference", "revision reference", "approval reference", "body"])(
  "bundle refuses %s",
  (kind) => {
    const input = bundle();
    const comment = input.comments[0],
      thread = input.threads[0];
    if (!comment || !thread) throw new Error("Missing fixture row");
    if (kind === "duplicate id") comment.id = thread.id;
    if (kind === "invalid id") Object.assign(comment, { id: "bad" });
    if (kind === "comment reference") comment.threadId = randomUUID();
    if (kind === "revision reference") thread.createdRevisionId = randomUUID();
    if (kind === "approval reference")
      Object.assign(input.review, { state: "approved", approvedRevision: randomUUID() });
    if (kind === "body") comment.body = "\ud800";
    expect(ImportBundle.safeParse(input).success).toBe(false);
  },
);

test.each(["Synthetic\nname", "Synthetic\u202ename", "Synthetic\u200dname"])(
  "refuses controls and format characters in machine name %j",
  (name) => {
    expect(MachineRegistration.safeParse({ instance: { id: randomUUID(), name }, code: "00000000" }).success).toBe(
      false,
    );
  },
);

test.each(["Synthetic\u2028name", " ", "\u3164", `a${"\u0301".repeat(199)}`])(
  "fix2: rejects machine names outside the browser allowlist (%j)",
  (name) => {
    expect(MachineRegistration.safeParse({ instance: { id: randomUUID(), name }, code: "00000000" }).success).toBe(
      false,
    );
  },
);
test("fix2: trims valid machine names", () => {
  expect(
    MachineRegistration.parse({ instance: { id: randomUUID(), name: "  Laptop (work)/1;._-  " }, code: "00000000" })
      .instance.name,
  ).toBe("Laptop (work)/1;._-");
});

test("import row counts are pure and count creation through latest", () => {
  const input = ImportBundle.parse(bundle());
  expect(importRowCount(input)).toBe(6);
  const revision = input.revisions[0],
    writeup = input.writeups[0],
    thread = input.threads[0];
  if (!revision || !writeup || !thread) throw new Error("Missing fixture row");
  const next = randomUUID();
  input.revisions.push({ ...revision, id: next, seq: 2 });
  input.writeups.push({ ...writeup, id: randomUUID(), revisionId: next });
  thread.target = { kind: "file", path: "界/a.md" };
  const before = structuredClone(input);
  expect(importRowCount(input)).toBe(9);
  expect(input).toEqual(before);
  thread.createdRevisionId = next;
  expect(importRowCount(input)).toBe(8);
});

test("importPublishInput copies only publish metadata from an untyped caller", () => {
  const input = ImportBundle.parse(bundle());
  const revisionId = input.revisions[0]?.id ?? "";
  const writeup = { overview: "", tldr: "", decisions: null, topics: {} };
  const fields = {
    links: [{ url: "https://example.com/notes", label: "Notes" }],
    repoUrl: "https://github.com/example/app",
    issueRefs: [{ number: 7, title: "Example issue", state: "open" }],
  } satisfies PublishMeta;
  const meta = { ...fields, tags: ["x"] } as unknown as PublishMeta;
  const request = importPublishInput(input, revisionId, writeup, meta);
  expect(request).toMatchObject(fields);
  expect(request).not.toHaveProperty("tags");
});

function markdownAssetBundle(path: string) {
  const input = ImportBundle.parse(bundle());
  const revisionId = input.revisions[0]?.id ?? "";
  const doc = {
    id: randomUUID(),
    revisionId,
    path: "plan.md",
    oldPath: null,
    role: "doc" as const,
    status: null,
    topicSlug: null,
    ord: 0,
    oldBlob: null,
    newBlob: "a".repeat(64),
    renderedBlob: null,
    flag: null,
    parentDocId: null,
  };
  const asset = {
    ...doc,
    id: randomUUID(),
    path,
    role: "asset" as const,
    ord: 1,
    parentDocId: doc.id,
  };
  const association = { revisionId, docId: doc.id, assetId: asset.id };
  return { input, revisionId, doc, asset, association };
}

test.each(["mp4", "WEBM", "dir/mp4"])("refuses a bare recording extension on import at %s", (path) => {
  const { input, doc, asset, association } = markdownAssetBundle(path);
  expect(ImportBundle.safeParse({ ...input, files: [{ ...asset, parentDocId: null }] }).success).toBe(false);
  expect(ImportBundle.safeParse({ ...input, files: [doc, asset] }).success).toBe(false);
  const htmlDoc = { ...doc, path: "plan.html", id: randomUUID(), ord: 2 };
  const files = [doc, htmlDoc, { ...asset, parentDocId: htmlDoc.id }];
  expect(ImportBundle.safeParse({ ...input, files, docAssets: [association] }).success).toBe(false);
});

test.each(["png", "a.png", "a.mp4", "a.webm"])("imports Markdown asset %s", async (path) => {
  const { importPublishInput, PublishRequest } = await import("./index.ts");
  const { input, revisionId, doc, asset, association } = markdownAssetBundle(path);
  const writeup = { overview: "", tldr: "", decisions: null, topics: {} };
  for (const parentDocId of [doc.id, null]) {
    const parsed = ImportBundle.parse({
      ...input,
      files: [doc, { ...asset, parentDocId }],
      docAssets: [association],
    });
    const request = PublishRequest.parse(importPublishInput(parsed, revisionId, writeup));
    expect(request.files[0]?.assets).toEqual([asset.path]);
    expect(request.files[1]?.parent).toBe(parentDocId ? doc.path : undefined);
  }
  const old = ImportBundle.parse({ ...input, files: [doc] });
  expect(PublishRequest.parse(importPublishInput(old, revisionId, writeup)).files[0]?.assets).toBeUndefined();
  for (const patch of [
    { files: [{ ...doc, view: "source" }, asset] },
    { files: [doc, { ...asset, path: "docs/a.svg" }] },
    { files: [doc, { ...asset, path: "docs/a.mov" }] },
    { files: [doc, { ...asset, role: "diff" }] },
    { files: [doc, { ...asset, parentDocId: randomUUID() }] },
    { docAssets: [{ ...association, revisionId: randomUUID() }] },
    { docAssets: [association, association] },
  ])
    expect(ImportBundle.safeParse({ ...input, files: [doc, asset], docAssets: [association], ...patch }).success).toBe(
      false,
    );
  // The parent validator also rejects SVG without an association.
  expect(ImportBundle.safeParse({ ...input, files: [doc, { ...asset, path: "docs/a.svg" }] }).success).toBe(false);
});

test("only removed writeup assets carry a removal hash and epoch time together", () => {
  const input = bundle();
  const file = {
    id: randomUUID(),
    revisionId: input.revisions[0]?.id,
    ord: 0,
    path: "clip.mp4",
    role: "asset",
    status: null,
    topicSlug: null,
    parentDocId: null,
    oldPath: null,
    oldBlob: null,
    newBlob: null,
    renderedBlob: null,
    flag: null,
    removedBlob: "f".repeat(64),
    removedAt: 123,
  };
  const parse = (patch: object) => ImportBundle.safeParse({ ...input, files: [{ ...file, ...patch }] });
  expect(parse({}).data?.files[0]).toEqual(file);
  for (const patch of [
    { removedBlob: undefined },
    { removedBlob: "invalid" },
    { removedAt: undefined },
    { removedAt: 1.5 },
    { newBlob: file.removedBlob },
    { role: "doc" },
    { path: "doc.pdf" },
  ])
    expect(parse(patch).success).toBe(false);
});

test("import links picks to contributor question comments and counts a standing pick as Go feedback", () => {
  const rows = bundle();
  const thread = rows.threads[0];
  const comment = rows.comments[0];
  if (!thread || !comment) throw new Error("Missing fixture rows");
  const { reviewId, createdAt, createdRevisionId: revisionId } = thread;
  const target = { kind: "question", path: "fruit.json", questionId: "fruit" };
  const file = {
    id: randomUUID(),
    revisionId,
    path: target.path,
    oldPath: null,
    role: "questions",
    ord: 0,
    status: null,
    topicSlug: null,
    parentDocId: null,
    oldBlob: null,
    newBlob: "c".repeat(64),
    renderedBlob: "d".repeat(64),
    flag: null,
  };
  const contributor = { id: randomUUID(), name: "Synthetic tablet", label: "Garden", reviewId, createdAt };
  const send = {
    id: randomUUID(),
    reviewId,
    revisionId,
    kind: "go",
    mode: "explain",
    instruction: null,
    deliveryId: null,
    setAsideAt: null,
    createdAt,
  };
  const pick = {
    commentId: comment.id,
    questionId: target.questionId,
    choices: [{ id: "pear", label: "Pear" }],
    fingerprint: "e".repeat(64),
    sendId: send.id,
  };
  const input = {
    ...rows,
    files: [file],
    threads: [
      { ...thread, target },
      { ...thread, target, id: randomUUID() },
    ],
    contributors: [contributor],
    comments: [{ ...comment, author: "contributor", contributorId: contributor.id }],
    picks: [pick],
    sends: [send],
  };
  const parsed = ImportBundle.parse(input);
  expect(parsed.picks).toEqual([pick]);
  expect(importRowCount(parsed)).toBe(importRowCount({ ...parsed, picks: [] }) + 1);
  expect(ImportBundle.safeParse({ ...input, sends: [], picks: [{ ...pick, sendId: null }] }).success).toBe(true);
  const dismissed = [{ ...thread, target, state: "resolved" }];
  expect(
    ImportBundle.safeParse({ ...input, threads: dismissed, sends: [], picks: [{ ...pick, sendId: null }] }).success,
  ).toBe(true);
  for (const patch of [
    { threads: dismissed },
    { picks: undefined, sends: [] },
    { picks: [pick, pick] },
    { picks: [{ ...pick, questionId: "tree" }] },
    { picks: [{ ...pick, sendId: null }] },
    { sends: [] },
    { sends: [{ ...send, kind: "approve", mode: null }] },
    { picks: [{ ...pick, commentId: randomUUID() }] },
    { threads: [thread] },
    { comments: [comment], threads: [thread] },
  ])
    expect(ImportBundle.safeParse({ ...input, ...patch }).success).toBe(false);
});
