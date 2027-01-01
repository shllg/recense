import { expect, test } from "vitest";
import { z } from "zod";
import * as contract from "./index.ts";

test("review revision history defaults missing activity and validates reported activity", () => {
  const revisions = contract.ReviewView.shape.revisions;
  const older = { seq: 1, createdAt: "2026-01-01T00:00:00.000Z" };
  expect(revisions.parse([older])).toEqual([{ ...older, sends: 0, sentComments: 0, approval: null }]);
  const full = { ...older, sends: 2, sentComments: 5, approval: "set-aside" };
  expect(contract.ReviewRevision.parse(full)).toEqual(full);
  for (const patch of [
    { sends: -1 },
    { sends: 0.5 },
    { sentComments: -1 },
    { sentComments: 1.5 },
    { approval: "open" },
  ])
    expect(revisions.safeParse([{ ...full, ...patch }]).success).toBe(false);
});

test("agent reviews default omitted diff and answer metadata to null and round-trip reported values", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const revision = { revision: 1, head: "a".repeat(40) };
  const older = {
    id,
    title: "Synthetic",
    branch: "feature",
    state: "approved",
    turn: null,
    newest: revision,
    approved: revision,
    updatedAt: "2026-01-01T00:00:00.000Z",
    url: `http://127.0.0.1:3636/r/${id}`,
  };
  expect(contract.AgentReviewItem.parse(older)).toEqual({
    ...older,
    tags: [],
    answerWaiting: null,
    answerKind: null,
    newest: { ...revision, diff: null },
    approved: { ...revision, diff: null },
  });
  const legacyDiff = { files: contract.LIMITS.filesPerRevision, digest: "ab".repeat(32) };
  expect(contract.AgentReviewDiff.parse(legacyDiff)).toEqual({ ...legacyDiff, hashDigest: null, hashOnly: [] });
  const diff = { ...legacyDiff, hashDigest: "cd".repeat(32), hashOnly: [{ path: "data.bin", side: "old" }] };
  const full = {
    ...older,
    tags: [],
    answerWaiting: true,
    answerKind: "approve",
    newest: { ...revision, diff },
    approved: { ...revision, diff },
  };
  expect(contract.AgentReviewItem.parse(full)).toEqual(full);
  expect(contract.AgentReviewItem.safeParse({ ...full, answerWaiting: 0 }).success).toBe(false);
  expect(contract.AgentReviewItem.safeParse({ ...full, answerKind: "pending" }).success).toBe(false);
  for (const patch of [
    { files: -1 },
    { files: 0.5 },
    { files: contract.LIMITS.filesPerRevision + 1 },
    { digest: "a".repeat(63) },
    { digest: "A".repeat(64) },
    { digest: "g".repeat(64) },
    { hashDigest: "A".repeat(64) },
    { hashOnly: [{ path: "data.bin", side: "both" }] },
    { hashOnly: [{ path: "../data.bin", side: "new" }] },
    { hashOnly: Array(2 * contract.LIMITS.filesPerRevision + 1).fill(diff.hashOnly[0]) },
  ]) {
    expect(
      contract.AgentReviewItem.safeParse({ ...full, approved: { ...revision, diff: { ...diff, ...patch } } }).success,
    ).toBe(false);
  }
});

test("HTML doc images are optional, bounded asset paths", () => {
  const schema = contract.RevisionView.shape.docs;
  const doc = { path: "page.html", kind: "html", contentUrl: "/content/synthetic/page.html" };
  for (const images of [[], ["images/first.png", "images/second image.svg"]])
    expect(schema.parse([{ ...doc, images }])).toEqual([{ ...doc, images }]);
  for (const images of [
    ["../outside.png"],
    ["https://example.com/image.png"],
    [42],
    Array.from({ length: contract.LIMITS.filesPerRevision + 1 }, () => "image.png"),
  ])
    expect(schema.safeParse([{ ...doc, images }]).success).toBe(false);
});

test("HTML doc looks accept recense, custom or absence, and reject other values", () => {
  const schema = contract.RevisionView.shape.docs;
  const doc = { path: "page.html", kind: "html", contentUrl: "/content/synthetic/page.html" };
  expect(schema.parse([doc])).toEqual([doc]);
  for (const look of ["recense", "custom"]) expect(schema.parse([{ ...doc, look }])).toEqual([{ ...doc, look }]);
  for (const look of ["other", "RECENSE", "", null, false])
    expect(schema.safeParse([{ ...doc, look }]).success).toBe(false);
  expect(schema.parse([{ ...doc, colorScheme: "light" }])).toEqual([{ ...doc, colorScheme: "light" }]);
  for (const colorScheme of ["auto", "dark", "", null, false])
    expect(schema.safeParse([{ ...doc, colorScheme }]).success).toBe(false);
});

test("review views validate their states, limits, rendered blocks and doc variants", () => {
  expect(contract.ReviewState.options).toEqual(["open", "approved", "settled"]);
  expect(contract.LIMITS.inboxItems).toBe(200);
  const id = "11111111-1111-4111-8111-111111111111";
  const item = {
    id,
    title: "Synthetic",
    origin: { id, name: "Workshop" },
    repo: null,
    branch: null,
    state: "open",
    newestRevision: 1,
    unsentCount: 0,
    openThreads: 0,
    agentWaiting: false,
    pendingSend: false,
    updatedAt: "2026-01-01T00:00:00.000Z",
    movedTo: null,
    list: "active",
    snoozed: false,
    snoozedUntil: null,
    activeUntil: null,
    releasedAt: null,
    pickedUpAt: null,
    kind: "review",
  };
  expect(contract.InboxItem.safeParse({ ...item, pickedUpAt: "2026-01-01T00:00:00.000Z" }).success).toBe(true);
  expect(contract.InboxItem.safeParse({ ...item, pickedUpAt: "yesterday" }).success).toBe(false);
  const { pickedUpAt: _omitted, ...withoutPickedUp } = item;
  expect(contract.InboxItem.safeParse(withoutPickedUp).success).toBe(false);
  expect(contract.InboxItem.parse(item).createdAt).toBeNull();
  expect(contract.InboxItem.parse(item).project).toBeNull();
  expect(contract.InboxItem.parse(item).needsYouCount).toBeNull();
  for (const needsYouCount of [0, contract.LIMITS.needsYouItems])
    expect(contract.InboxItem.parse({ ...item, needsYouCount }).needsYouCount).toBe(needsYouCount);
  for (const needsYouCount of [-1, contract.LIMITS.needsYouItems + 1])
    expect(contract.InboxItem.parse({ ...item, needsYouCount }).needsYouCount).toBeNull();
  expect(contract.ReviewView.parse({ ...item, revisions: [] }).project).toBeNull();
  expect(contract.ReviewView.parse({ ...item, revisions: [] }).related).toEqual([]);
  // Four blocks of 200 plus up to 50 pins missing from those blocks.
  expect(
    contract.InboxList.safeParse({
      approvedActiveHours: 12,
      approvedActiveLimit: 5,
      serverTime: "2026-11-04T10:00:00.000Z",
      items: Array.from({ length: 850 }, () => item),
    }).success,
  ).toBe(true);
  expect(
    contract.InboxList.safeParse({
      approvedActiveHours: 12,
      approvedActiveLimit: 5,
      serverTime: "2026-11-04T10:00:00.000Z",
      items: Array.from({ length: 851 }, () => item),
    }).success,
  ).toBe(false);
  expect(
    contract.RenderedBlock.safeParse({
      id: "overview-12345678",
      section: "overview",
      kind: "paragraph",
      html: "<p>Hi</p>",
      text: "Hi",
    }).success,
  ).toBe(true);
  expect(
    contract.RenderedBlock.safeParse({ id: "bad", section: "overview", kind: "script", html: "", text: "" }).success,
  ).toBe(false);
  expect(
    contract.RenderedBlock.safeParse({
      id: "overview-12345678",
      section: "overview",
      kind: "chart",
      html: "",
      text: "{}",
      source: "{}",
    }).success,
  ).toBe(true);
  const revision = {
    seq: 1,
    base: null,
    head: null,
    main: null,
    writeupEmpty: false,
    topics: [],
    files: [],
    writeup: { sections: [] },
    docs: [],
    threads: [],
    changedBlocks: [],
  };
  expect(contract.RevisionView.safeParse(revision).success).toBe(true);
  expect(
    contract.RevisionView.safeParse({
      ...revision,
      docs: [{ path: "a.html", kind: "html", contentUrl: "https://evil.example/a" }],
    }).success,
  ).toBe(false);
});

test("the optional PDF card marker survives parsing and older clients strip only the marker", () => {
  const block = {
    id: "doc-12345678-abcdef01",
    section: "doc-12345678",
    kind: "paragraph",
    html: "<p>docs/report.pdf</p>",
    text: "docs/report.pdf",
  };
  const card = { ...block, pdfCard: true };
  expect(contract.RenderedBlock.parse(card)).toStrictEqual(card);
  expect(contract.RenderedBlock.parse(block)).toStrictEqual(block);
  expect(contract.RenderedBlock.omit({ pdfCard: true }).parse(card)).toStrictEqual(block);
  expect(contract.RenderedBlock.safeParse({ ...block, pdfCard: false }).success).toBe(false);
  expect(contract.RenderedBlockKind.safeParse("pdf").success).toBe(false);
});

test("project names are nullable and bounded, with an absent name defaulting to null", () => {
  for (const schema of [contract.InboxItem.shape.project, contract.ReviewView.shape.project]) {
    expect(schema.parse(null)).toBeNull();
    expect(schema.parse(undefined)).toBeNull();
    expect(schema.parse("x".repeat(200))).toBe("x".repeat(200));
    expect(schema.safeParse("").success).toBe(false);
    expect(schema.safeParse("x".repeat(201)).success).toBe(false);
  }
});

test("changed blocks retain validated IDs and positive revision sequences", () => {
  const schema = contract.RevisionView.shape.changedBlocks;
  const change = { blockId: "overview-12345678", revision: 3 };
  expect(schema.parse([change])).toEqual([change]);
  expect(schema.safeParse([{ ...change, blockId: "bad" }]).success).toBe(false);
  for (const revision of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, null, undefined]) {
    expect(schema.safeParse([{ ...change, revision }]).success).toBe(false);
  }
});

test("only unplaced threads can carry a positive addressed revision", () => {
  const thread = {
    id: "11111111-1111-4111-8111-111111111111",
    target: { kind: "file", path: "index.ts" },
    state: "answered",
    createdOn: 1,
    placement: { status: "unplaced", reason: "file-gone" },
    comments: [],
  };
  expect(contract.ThreadView.parse(thread)).toEqual(thread);
  expect(contract.ThreadView.parse({ ...thread, addressedIn: 2 }).addressedIn).toBe(2);
  const placed = { ...thread, placement: { status: "placed", location: thread.target } };
  expect(contract.ThreadView.parse(placed)).toEqual(placed);
  expect(contract.ThreadView.safeParse({ ...placed, addressedIn: 2 }).success).toBe(false);
  for (const addressedIn of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, null])
    expect(contract.ThreadView.safeParse({ ...thread, addressedIn }).success).toBe(false);
});

test("comment updatedAt is an optional ISO timestamp", () => {
  const schema = contract.ThreadView.shape.comments.element.shape.updatedAt;
  const time = "2026-03-04T05:06:07.123Z";
  expect(schema.parse(time)).toBe(time);
  expect(schema.parse(undefined)).toBeUndefined();
  for (const value of [null, 123, "yesterday", "2026-03-04"]) expect(schema.safeParse(value).success).toBe(false);
});

test("only contributor comments carry a contributor and they cannot answer, report an outcome or be sent", () => {
  const schema = contract.ThreadView.shape.comments.element;
  const comment = {
    id: "11111111-1111-4111-8111-111111111111",
    author: "contributor",
    contributor: { name: "Synthetic machine", label: "Routing" },
    body: "Check retries.",
    sent: false,
    sentOn: null,
  };
  expect(schema.parse(comment)).toEqual(comment);
  for (const patch of [
    { contributor: undefined },
    { author: "user" },
    { author: "agent" },
    { answer: { choices: [] } },
    { outcome: "held" },
    { sent: true },
    { sentOn: 1 },
  ])
    expect(schema.safeParse({ ...comment, ...patch }).success).toBe(false);
});

test("comment sentOn is a required nullable positive revision sequence", () => {
  const schema = contract.ThreadView.shape.comments.element;
  const comment = {
    id: "11111111-1111-4111-8111-111111111111",
    author: "user",
    body: "Please explain.",
    sent: true,
    sentOn: 2,
  };
  expect(schema.parse(comment)).toEqual(comment);
  expect(schema.parse({ ...comment, sent: false, sentOn: null }).sentOn).toBeNull();
  expect(schema.parse({ ...comment, author: "agent", sent: false, sentOn: null }).sentOn).toBeNull();
  for (const sentOn of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, undefined]) {
    expect(schema.safeParse({ ...comment, sentOn }).success).toBe(false);
  }
});

test("rendered glossary terms are optional, bounded and reference validated blocks", () => {
  const term = { term: "Budget", definition: "Attempts.", blockId: "glossary-12345678" };
  expect(contract.RenderedWriteup.parse({ sections: [], terms: [term] }).terms).toEqual([term]);
  expect(contract.RenderedWriteup.parse({ sections: [] })).not.toHaveProperty("terms");
  for (const patch of [{ blockId: "bad" }, { term: "" }, { term: "x".repeat(101) }, { definition: "x".repeat(2001) }])
    expect(contract.RenderedWriteup.safeParse({ sections: [], terms: [{ ...term, ...patch }] }).success).toBe(false);
  expect(contract.GlossaryTerm.parse({ ...term, term: "x".repeat(100), definition: "x".repeat(2000) })).toBeDefined();
  expect(contract.GlossaryTerm.parse({ ...term, definition: "" })).toBeDefined();
  expect(
    contract.RenderedWriteup.safeParse({ sections: [], terms: Array.from({ length: 50 }, () => term) }).success,
  ).toBe(true);
  expect(
    contract.RenderedWriteup.safeParse({ sections: [], terms: Array.from({ length: 51 }, () => term) }).success,
  ).toBe(false);
});

test("rendered writeups omit invalid stored areas instead of refusing the revision", () => {
  expect(contract.RenderedWriteup.parse({ sections: [], area: "Requests" }).area).toBe("Requests");
  for (const area of ["", " ", "x".repeat(61), "bad\u200earea", "bad\narea", "\ud800", 42, null]) {
    expect(contract.RenderedWriteup.parse({ sections: [], area }).area).toBeUndefined();
  }
  const schema = contract.RevisionView.shape.changedSince;
  for (const changedSince of [undefined, 1, 3]) expect(schema.parse(changedSince)).toBe(changedSince);
  for (const changedSince of [null, 0, -1, 1.5]) expect(schema.safeParse(changedSince).success).toBe(false);
});

test("rendered checked preserves item block IDs and drops invalid stored metadata", () => {
  const item = { kind: "ran", blockIds: ["checked-0123abcd", "checked-0123abcd-2"] };
  expect(contract.RenderedWriteup.parse({ sections: [], checked: [item] }).checked).toEqual([item]);
  expect(contract.RenderedWriteup.parse({ sections: [] })).not.toHaveProperty("checked");
  for (const checked of [
    [],
    [{ ...item, kind: "other" }],
    [{ ...item, blockIds: ["overview-0123abcd"] }],
    Array.from({ length: 13 }, () => item),
  ]) {
    expect(contract.RenderedWriteup.parse({ sections: [], checked }).checked).toBeUndefined();
  }
});

test("rendered needsYou preserves valid and empty lists and drops invalid stored values", () => {
  const item = { kind: "answer", topic: "routing", blockIds: ["needsYou-0123abcd", "needsYou-0123abcd-2"] };
  for (const needsYou of [[], [item]]) {
    expect(contract.RenderedWriteup.parse({ sections: [], needsYou }).needsYou).toEqual(needsYou);
  }
  expect(contract.RenderedWriteup.parse({ sections: [] })).not.toHaveProperty("needsYou");
  for (const needsYou of [
    null,
    42,
    [{ ...item, kind: "unknown" }],
    [{ ...item, topic: "Bad slug" }],
    [{ ...item, blockIds: ["overview-0123abcd"] }],
    [{ ...item, blockIds: ["bad"] }],
    Array.from({ length: 5 }, () => item),
  ]) {
    expect(contract.RenderedWriteup.parse({ sections: [], needsYou }).needsYou).toBeUndefined();
  }
  const block = {
    id: item.blockIds[0],
    section: "needsYou",
    kind: "paragraph",
    html: "<p>Choose.</p>",
    text: "Choose.",
  };
  expect(
    contract.RenderedWriteup.parse({
      sections: [{ key: "needsYou", label: "Needs you", topic: null, blocks: [block] }],
      needsYou: [item],
    }).needsYou,
  ).toEqual([item]);
});

test("a revision can include each row's question id and open state without changing the writeup input", () => {
  const question = { id: "needs-you-0123456789abcdef", open: false };
  const row = { kind: "decide", blockIds: ["needsYou-0123abcd"] };
  const options = [
    { id: "keep", label: "Keep", recommended: true },
    { id: "drop", label: "Drop" },
  ];
  const writeup = { sections: [], needsYou: [{ ...row, options, question }] };
  for (const invalid of [
    { ...row, options: options.slice(1) },
    { ...row, kind: "accept", options },
  ]) {
    expect(contract.RenderedWriteup.parse({ sections: [], needsYou: [invalid] }).needsYou).toBeUndefined();
  }
  const extended = options.map((option) => ({ ...option, future: true }));
  expect(contract.RenderedWriteup.parse({ sections: [], needsYou: [{ ...row, options: extended }] }).needsYou).toEqual([
    { ...row, options },
  ]);
  expect(contract.RevisionView.shape.writeup.parse(writeup)).toEqual(writeup);
  const input = { kind: row.kind, text: "Keep one sample." };
  expect(contract.NeedsYouItem.parse({ ...input, question })).toEqual(input);
  for (const invalid of [{ ...question, id: "bad id" }, { id: question.id }, { ...question, open: 1 }]) {
    const parsed = contract.RevisionView.shape.writeup.parse({
      sections: [],
      needsYou: [{ ...row, question: invalid }],
    });
    expect(parsed.needsYou).toBeUndefined();
  }
});

test("rendered newInRevision preserves valid lists and drops invalid stored values", () => {
  const item = { topic: "routing", blockIds: ["newInRevision-0123abcd", "newInRevision-0123abcd-2"] };
  for (const newInRevision of [
    [item],
    [{ ...item, blockId: "doc-0123abcd-0123abcd" }],
    [{ ...item, blockId: "doc-0123abcd-0123abcd-2" }],
    [{ ...item, thread: "11111111-1111-4111-8111-111111111111" }],
    [{ ...item, blockId: "t-routing-body-0123abcd" }],
    [{ section: "checked", blockId: "checked-0123abcd", blockIds: item.blockIds }],
    [{ blockId: "overview-0123abcd", blockIds: [] }],
  ]) {
    expect(contract.RenderedWriteup.parse({ sections: [], newInRevision }).newInRevision).toEqual(newInRevision);
  }
  expect(contract.RenderedWriteup.parse({ sections: [] })).not.toHaveProperty("newInRevision");
  for (const newInRevision of [
    [],
    null,
    42,
    [{ ...item, section: "unknown" }],
    [{ ...item, topic: "Bad slug" }],
    [{ ...item, blockIds: ["overview-0123abcd"] }],
    [{ ...item, blockIds: ["bad"] }],
    [{ ...item, blockId: "bad" }],
    [{ ...item, blockId: "newInRevision-0123abcd" }],
    [{ ...item, thread: "bad" }],
    Array.from({ length: 13 }, () => item),
  ]) {
    expect(contract.RenderedWriteup.parse({ sections: [], newInRevision }).newInRevision).toBeUndefined();
  }
  const block = {
    id: item.blockIds[0],
    section: "newInRevision",
    kind: "paragraph",
    html: "<p>Choose.</p>",
    text: "Choose.",
  };
  expect(
    contract.RenderedWriteup.parse({
      sections: [{ key: "newInRevision", label: "New in this revision", topic: null, blocks: [block] }],
      newInRevision: [item],
    }).newInRevision,
  ).toEqual([item]);
});

test("related reviews default to an empty list and cap code reviews plus one intent review", () => {
  expect(contract.LIMITS.relatedReviews).toBe(8);
  const schema = contract.ReviewView.shape.related;
  expect(schema.parse(undefined)).toEqual([]);
  const entry = {
    id: "22222222-2222-4222-8222-222222222222",
    role: "intent",
    title: "Synthetic intent",
    state: "approved",
  };
  expect(contract.RelatedReview.parse(entry)).toEqual(entry);
  expect(schema.parse([entry, { ...entry, role: "code", state: "open" }])).toHaveLength(2);
  expect(schema.safeParse(Array.from({ length: 9 }, () => entry)).success).toBe(true);
  expect(schema.safeParse(Array.from({ length: 10 }, () => entry)).success).toBe(false);
  for (const patch of [
    { id: "bad" },
    { role: "other" },
    { state: "unknown" },
    { title: " " },
    { title: "x".repeat(201) },
  ])
    expect(contract.RelatedReview.safeParse({ ...entry, ...patch }).success).toBe(false);
});

test("deviations are a revision section and a rendered section with stable block ids", () => {
  expect(contract.NewInRevisionSection.parse("deviations")).toBe("deviations");
  const block = {
    id: "deviations-12345678",
    section: "deviations",
    kind: "paragraph",
    html: "<p>None.</p>",
    text: "None.",
  };
  expect(contract.BlockId.parse(block.id)).toBe(block.id);
  expect(
    contract.RenderedWriteup.parse({
      sections: [{ key: "deviations", label: "Deviations from the approved intent", topic: null, blocks: [block] }],
    }).sections[0]?.blocks,
  ).toEqual([block]);
});

test("the look `emend`, as named before the rename, is accepted and read as `recense`", () => {
  const schema = contract.RevisionView.shape.docs;
  const doc = { path: "page.html", kind: "html", contentUrl: "/content/synthetic/page.html" };
  expect(schema.parse([{ ...doc, look: "emend" }])).toEqual([{ ...doc, look: "recense" }]);
  expect(contract.HtmlLookValue.parse("emend")).toBe("recense");
  expect(contract.HtmlLookValue.safeParse("EMEND").success).toBe(false);
});

test("the wire spells the recense look `emend`, so 0.17 readers still accept it in both directions", () => {
  // The schemas of 0.17: an old CLI reading a publish response, an old hub reading an import bundle row.
  const oldLook = z.enum(["emend", "custom"]);
  const oldPublishResponse = z.object({ htmlLooks: z.array(z.object({ path: z.string(), look: oldLook })).optional() });
  const oldImportFile = z.object({ look: oldLook.nullable().optional() });
  expect(contract.wireHtmlLook("recense")).toBe("emend");
  expect(contract.wireHtmlLook("custom")).toBe("custom");
  // New hub to old CLI: the wire value passes the old schema and the new one reads it as `recense`.
  const response = { htmlLooks: [{ path: "a.html", look: contract.wireHtmlLook("recense") }] };
  expect(oldPublishResponse.parse(response)).toEqual(response);
  expect(contract.PublishResponse.shape.htmlLooks.parse(response.htmlLooks)).toEqual([
    { path: "a.html", look: "recense" },
  ]);
  // New CLI to old hub: a request row carries `emend`, and a new hub reads `emend` or `recense` alike.
  const row = { look: contract.wireHtmlLook("recense") };
  expect(oldImportFile.parse(row)).toEqual(row);
  expect(oldImportFile.safeParse({ look: "recense" }).success).toBe(false);
  expect(contract.HtmlLookValue.parse(row.look)).toBe("recense");
  expect(contract.HtmlLookValue.parse("recense")).toBe("recense");
});

test("an older revision without resources parses with an empty resource list", () => {
  const revision = {
    seq: 1,
    base: null,
    head: null,
    main: null,
    writeupEmpty: true,
    topics: [],
    files: [],
    writeup: { sections: [] },
    docs: [],
    threads: [],
    changedBlocks: [],
  };
  expect(contract.RevisionView.parse(revision).resources).toEqual([]);
  const resource = { path: "file.pdf", title: null, pages: 1, bytes: 1024, url: `/api/v1/media/${"a".repeat(64)}` };
  expect(contract.RevisionView.parse({ ...revision, resources: [resource] }).resources).toEqual([resource]);
  for (const patch of [{ pages: 0 }, { pages: 100001 }, { bytes: -1 }, { url: "/arbitrary" }])
    expect(contract.RevisionView.safeParse({ ...revision, resources: [{ ...resource, ...patch }] }).success).toBe(
      false,
    );
});
