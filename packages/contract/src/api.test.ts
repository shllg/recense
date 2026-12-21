import { expect, test } from "vitest";
import {
  API_PREFIX,
  Capabilities,
  DownloadComments,
  DownloadDiff,
  DownloadDocIds,
  DownloadTheme,
  FileFlag,
  FileRole,
  FileStatus,
  LIMITS,
  MIN_CLIENT_VERSION,
  OTHER_TOPIC,
  PublishResponse,
  reviewDownloadPath,
  SCOPES_BY_KIND,
  Scope,
  ServerStopping,
  ServerStopRequest,
  TokenKind,
} from "./index.ts";

test("exports the v1 API, limits, file vocabulary and reserved fallback", () => {
  expect(API_PREFIX).toBe("/api/v1");
  expect(MIN_CLIENT_VERSION).toBe("0.1.0");
  expect(LIMITS).toEqual({
    themes: 50,
    themeFileBytes: 32768,
    themeFontFiles: 16,
    themeFontBytes: 4194304,
    themeProblems: 20,
    inboxItems: 200,
    groups: 50,
    pins: 50,
    groupNameChars: 80,
    tags: 200,
    itemTags: 16,
    agentTags: 50,
    agentMachineTags: 20,
    agentItemTags: 8,
    tagNameChars: 40,
    savedViews: 50,
    viewNameChars: 60,
    agentReviews: 100,
    binItems: 200,
    doneItems: 100,
    doneQueryChars: 200,
    doneQueryWords: 8,
    itemSearchItems: 50,
    itemBranchChoices: 20,
    itemProjectChoices: 20,
    itemQueryBytes: 8192,
    itemQueryDepth: 4,
    itemQueryNodes: 32,
    itemQueryValues: 32,
    itemQueryDays: 3650,
    itemQueryPage: 100,
    itemQueryMaxItems: 10000,
    itemQueryRequestBytes: 16384,
    importRevisions: 1000,
    importThreads: 1000,
    importComments: 10000,
    importSends: 1000,
    importDeliveries: 1000,
    importRows: 50000,
    importRenderedBytes: 1073741824,
    importDerivedBytes: 67108864,
    importPlacementBytes: 1073741824,
    chartSourceChars: 4000,
    chartSeries: 4,
    chartBarLabels: 12,
    chartLineLabels: 24,
    chartSparklineValues: 60,
    chartTitleChars: 80,
    chartLabelChars: 32,
    chartUnitChars: 8,
    chartValueMax: 1_000_000_000_000,
    publicJsonBytes: 4096,
    commentBodyChars: 20000,
    contributionComments: 30,
    contributionBodyChars: 200000,
    contributionMs: 240_000,
    contributorComments: 150,
    itemContributorComments: 600,
    contributorContextBytes: 131072,
    contributorsPerGrant: 12,
    activeGrantsPerItem: 10,
    contributorLabelChars: 60,
    contributorNameChars: 200,
    grantMs: 86_400_000,
    grantBatches: 100,
    instructionChars: 4000,
    quoteChars: 2000,
    rectPx: 1000000,
    relatedReviews: 8,
    prefixSuffixChars: 32,
    commentHintChars: 200,
    diffContextLines: 3,
    titleChars: 200,
    areaChars: 60,
    newInRevisionItems: 12,
    newInRevisionChars: 300,
    newInRevisionQuoteChars: 120,
    needsYouItems: 4,
    needsYouChars: 300,
    questionsPerSet: 50,
    questionPromptChars: 300,
    questionOptions: 6,
    questionOptionLabelChars: 120,
    questionSetBytes: 2097152,
    checkedItems: 12,
    headingsPerDoc: 1024,
    htmlPartsPerDoc: 10000,
    htmlPartsPerRevision: 100000,
    htmlPartsPerImport: 1000000,
    headingTextChars: 200,
    headingIdChars: 256,
    headingLookupBytesPerRevision: 33554432,
    diffSideBytes: 1048576,
    markdownDocBytes: 1048576,
    sourceLinesPerRevision: 200000,
    sourceBytesPerRevision: 16777216,
    htmlDocBytes: 8388608,
    pubStylesheetBytes: 1048576,
    downloadInlineBytes: 134217728,
    downloadCommentBytes: 33554432,
    downloadDocs: 50,
    assetBytes: 26214400,
    htmlDocWithAssetsBytes: 52428800,
    revisionBytes: 268435456,
    blocksPerRevision: 100000,
    renderedBytesPerRevision: 268435456,
    filesPerRevision: 10000,
    mediaPerRevision: 50,
    pinsPerImage: 9,
    pinNoteChars: 200,
    resourcesPerRevision: 50,
    agentNotesPerFile: 8,
    agentNotesPerRevision: 64,
    pathChars: 4096,
    pathSegmentChars: 255,
    topicsPerReview: 200,
    summaryChars: 2000,
    glossaryTerms: 50,
    glossaryTermChars: 100,
    glossaryAliases: 8,
    glossaryDefinitionChars: 2000,
    blastScopeChars: 32,
    blastNoteChars: 2000,
    writeupSectionBytes: 1048576,
    writeupBytes: 2097152,
    targetLines: 1000,
    targetTextChars: 65536,
    contextLineChars: 2000,
    commentsPerHandoff: 5000,
    handoffBytes: 16777216,
    waitingTakesPerOwner: 32,
    historyPerComment: 500,
    instructionsPerHandoff: 100,
    versionChars: 64,
    featuresCount: 64,
    featureChars: 64,
    errorMessageChars: 1000,
    publishJsonBytes: 8388608,
    requestJsonBytes: 1048576,
  });
  expect(FileRole.options).toEqual(["diff", "doc", "asset", "questions"]);
  expect(FileStatus.options).toEqual(["added", "modified", "deleted", "renamed", "mode-changed"]);
  expect(FileFlag.options).toEqual(["binary", "oversized"]);
  expect(OTHER_TOPIC).toEqual({ slug: "other", title: "Other changes" });
});

test.each([
  ["diff side", LIMITS.diffSideBytes],
  ["question set", LIMITS.questionSetBytes],
  ["Markdown doc", LIMITS.markdownDocBytes],
  ["HTML doc", LIMITS.htmlDocBytes],
  ["publish JSON", LIMITS.publishJsonBytes],
  // Import caps the serialized writeup source blob at publishJsonBytes.
  ["writeup source", LIMITS.publishJsonBytes],
  ["writeup strings", LIMITS.writeupBytes],
] as const)("the asset upload ceiling covers the %s blob limit", (_role, limit) => {
  expect(LIMITS.assetBytes).toBeGreaterThanOrEqual(limit);
});

test("assigns only the specified scopes to each token kind", () => {
  expect([...Scope.options].sort()).toEqual(
    [
      "pairings:create",
      "devices:manage",
      "settings:manage",
      "server:stop",
      "publish",
      "take",
      "reply",
      "links:read",
      "contribute",
      "read",
      "comment",
      "send",
    ].sort(),
  );
  for (const scopes of Object.values(SCOPES_BY_KIND)) {
    for (const scope of scopes) expect(Scope.parse(scope)).toBe(scope);
  }
  expect(Scope.safeParse("approve").success).toBe(false);
  expect(TokenKind.options).toEqual(["admin", "agent", "reviewer"]);
  expect(SCOPES_BY_KIND).toEqual({
    admin: ["pairings:create", "devices:manage", "server:stop"],
    agent: ["publish", "take", "reply", "links:read", "contribute"],
    reviewer: ["read", "comment", "send", "pairings:create", "devices:manage", "settings:manage"],
  });
});

test("accepts initial and additive capabilities while stripping unknown fields", () => {
  const capabilities = { api: 1, version: "0.1.0", features: ["attach", "html-docs", "mcp"] };
  expect(Capabilities.parse({ ...capabilities, extra: true })).toEqual(capabilities);
  expect(Capabilities.safeParse({ ...capabilities, api: 2 }).success).toBe(false);
  expect(
    Capabilities.safeParse({ ...capabilities, features: [...capabilities.features, "future-feature"] }).success,
  ).toBe(true);
});

test("server stopping confirms only an accepted stop request", () => {
  expect(ServerStopRequest.parse({})).toEqual({});
  expect(ServerStopRequest.safeParse({ extra: true }).success).toBe(false);
  expect(ServerStopping.parse({ stopping: true })).toEqual({ stopping: true });
  for (const value of [{}, { stopping: false }, { stopping: "true" }, null])
    expect(ServerStopping.safeParse(value).success).toBe(false);
});

test("validates publish response ids, revision, URL and placement counts", () => {
  const response = {
    reviewId: "11111111-1111-4111-8111-111111111111",
    revision: 1,
    url: "http://127.0.0.1:3636/reviews/11111111-1111-4111-8111-111111111111",
    placed: 2,
    unplaced: 0,
    unrendered: [],
  };
  expect(PublishResponse.parse({ ...response, extra: true })).toEqual(response);
  for (const change of [
    { reviewId: "invalid" },
    { revision: 0 },
    { revision: 1.5 },
    { placed: -1 },
    { unplaced: 0.5 },
    { url: "not a url" },
    { url: "javascript:alert(1)" },
  ]) {
    expect(PublishResponse.safeParse({ ...response, ...change }).success).toBe(false);
  }
});

test("publish HTML looks are optional, bounded and never defaulted", () => {
  const response = {
    reviewId: "11111111-1111-4111-8111-111111111111",
    revision: 1,
    url: "http://127.0.0.1:3636/r/11111111-1111-4111-8111-111111111111",
    placed: 0,
    unplaced: 0,
  };
  expect(PublishResponse.parse(response)).not.toHaveProperty("htmlLooks");
  expect(PublishResponse.parse({ ...response, htmlLooks: [] }).htmlLooks).toEqual([]);
  const htmlLooks = [
    { path: "structure.html", look: "recense" },
    { path: "styled.html", look: "custom" },
    { path: "light.html", look: "recense", colorScheme: "light" },
  ];
  expect(PublishResponse.parse({ ...response, htmlLooks }).htmlLooks).toEqual(htmlLooks);
  const maximum = Array.from({ length: LIMITS.filesPerRevision }, (_, i) => ({ path: `${i}.html`, look: "recense" }));
  expect(PublishResponse.safeParse({ ...response, htmlLooks: maximum }).success).toBe(true);
  for (const invalid of [
    null,
    {},
    [{ path: "page.html", look: "other" }],
    ...["auto", "dark", "", null, false].map((colorScheme) => [{ path: "page.html", look: "recense", colorScheme }]),
    [{ path: "page.html" }],
    [{ path: "../page.html", look: "custom" }],
    [...maximum, { path: "extra.html", look: "recense" }],
  ])
    expect(PublishResponse.safeParse({ ...response, htmlLooks: invalid }).success).toBe(false);
});

test("publish keeps valid unmatched quotes and ignores an invalid notice list", () => {
  const response = {
    reviewId: "11111111-1111-4111-8111-111111111111",
    revision: 2,
    url: "http://127.0.0.1:3636",
    placed: 0,
    unplaced: 0,
    unrendered: ["plan.md"],
    htmlLooks: [{ path: "page.html", look: "custom" }],
  };
  expect(PublishResponse.parse(response)).not.toHaveProperty("unmatchedQuotes");
  const first = { index: 0, jump: "topic" };
  const last = { index: 11, jump: "files" };
  for (const unmatchedQuotes of [[first], [first, last], [{ index: 1, jump: "section" }], [{ index: 2, jump: "none" }]])
    expect(PublishResponse.parse({ ...response, unmatchedQuotes }).unmatchedQuotes).toEqual(unmatchedQuotes);
  const tooMany = Array.from({ length: LIMITS.newInRevisionItems + 1 }, (_, index) => ({ index, jump: "topic" }));
  for (const unmatchedQuotes of [
    null,
    [],
    [{ ...first, index: 12 }],
    [{ ...first, index: -1 }],
    [{ ...first, index: 1.5 }],
    [{ ...first, jump: "block" }],
    [first, { ...last, jump: "block" }],
    [{ index: 0 }],
    [last, first],
    [first, { ...first, jump: "none" }],
    tooMany,
  ])
    expect(PublishResponse.parse({ ...response, unmatchedQuotes })).toStrictEqual(response);
});

test("publish keeps valid missed targets and ignores an invalid list independently of writeup quotes", () => {
  const response = {
    reviewId: "11111111-1111-4111-8111-111111111111",
    revision: 2,
    url: "http://127.0.0.1:3636",
    placed: 0,
    unplaced: 0,
    unrendered: [],
    unmatchedQuotes: [{ index: 1, jump: "topic" }],
  };
  const doc = { index: 0, target: "doc", jump: "section" };
  const thread = { index: 11, target: "thread", jump: "none" };
  const maximum = Array.from({ length: LIMITS.newInRevisionItems }, (_, index) => ({ ...doc, index }));
  expect(PublishResponse.parse(response)).not.toHaveProperty("missedTargets");
  for (const missedTargets of [[doc], [doc, thread], maximum])
    expect(PublishResponse.parse({ ...response, missedTargets }).missedTargets).toEqual(missedTargets);
  for (const missedTargets of [
    [],
    [doc, { ...thread, target: "file" }],
    [doc, { ...thread, jump: "block" }],
    [thread, doc],
    [doc, { ...thread, index: doc.index }],
    [...maximum, { ...thread, index: 12 }],
    [{ ...doc, index: -1 }],
    [{ ...thread, index: 12 }],
    [{ ...doc, index: 1.5 }],
  ])
    expect(PublishResponse.parse({ ...response, missedTargets })).toStrictEqual(response);
});

test("builds a revision download path with an encoded review id", () => {
  expect(reviewDownloadPath("review/id ?", 3)).toBe("/api/v1/reviews/review%2Fid%20%3F/revisions/3/download");
});

test("download paths preserve doc order and encode every query value", () => {
  const path = reviewDownloadPath("review", 2);
  expect(reviewDownloadPath("review", 2, [])).toBe(path);
  expect(reviewDownloadPath("review", 2, ["b? /&", "a#="])).toBe(`${path}?doc=b%3F%20%2F%26&doc=a%23%3D`);
});

test("download paths add comments=1 after the docs", () => {
  const path = reviewDownloadPath("review", 2);
  expect(reviewDownloadPath("review", 2, [], { comments: true })).toBe(`${path}?comments=1`);
  expect(reviewDownloadPath("review", 2, ["a"], { comments: true })).toBe(`${path}?doc=a&comments=1`);
  expect(reviewDownloadPath("review", 2, [], { comments: false })).toBe(path);
});

test("download comments accept nothing or one 1", () => {
  expect(DownloadComments.parse([])).toEqual([]);
  expect(DownloadComments.parse(["1"])).toEqual(["1"]);
  for (const value of [["0"], ["true"], ["1", "1"], [""]]) {
    expect(DownloadComments.safeParse(value).success).toBe(false);
  }
});

test("download diff accepts nothing or one 1", () => {
  expect(DownloadDiff.parse([])).toEqual([]);
  expect(DownloadDiff.parse(["1"])).toEqual(["1"]);
  for (const value of [["2"], ["1", "1"]]) expect(DownloadDiff.safeParse(value).success).toBe(false);
});

test("download paths add diff=1 after docs and comments", () => {
  const path = reviewDownloadPath("review", 2);
  expect(reviewDownloadPath("review", 2, [], { diff: true })).toBe(`${path}?diff=1`);
  expect(reviewDownloadPath("review", 2, ["a"], { diff: true })).toBe(`${path}?doc=a&diff=1`);
  expect(reviewDownloadPath("review", 2, ["a"], { comments: true, diff: true })).toBe(
    `${path}?doc=a&comments=1&diff=1`,
  );
  expect(reviewDownloadPath("review", 2, [], { comments: true, diff: true })).toBe(`${path}?comments=1&diff=1`);
  expect(reviewDownloadPath("review", 2, [], { diff: false })).toBe(path);
});

test("download themes accept nothing or one base or name", () => {
  for (const value of [[], ["dark"], ["light"], ["x"]]) expect(DownloadTheme.parse(value)).toEqual(value);
  for (const value of [["system"], [""], ["Dark"], ["dark", "dark"], ["light", "light"], ["dark", "light"]])
    expect(DownloadTheme.safeParse(value).success).toBe(false);
});

test.each(["dark", "light"] as const)("download paths add theme=%s last", (theme) => {
  const path = reviewDownloadPath("review", 2);
  expect(reviewDownloadPath("review", 2, [], { theme })).toBe(`${path}?theme=${theme}`);
  expect(reviewDownloadPath("review", 2, ["a", "b"], { comments: true, diff: true, theme })).toBe(
    `${path}?doc=a&doc=b&comments=1&diff=1&theme=${theme}`,
  );
  expect(reviewDownloadPath("review", 2, [], { theme: undefined })).toBe(path);
});

test("download ids are distinct UUIDs with at most 50 entries", () => {
  const ids = Array.from({ length: 51 }, (_, n) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`);
  expect(DownloadDocIds.parse([])).toEqual([]);
  expect(DownloadDocIds.parse(ids.slice(0, 50))).toEqual(ids.slice(0, 50));
  for (const value of [ids, [ids[0], ids[0]], ["invalid"], "", [null]]) {
    expect(DownloadDocIds.safeParse(value).success).toBe(false);
  }
});

test("a publish response from a server before the rename names the look `recense`", () => {
  const response = {
    reviewId: "11111111-1111-4111-8111-111111111111",
    revision: 1,
    url: "http://127.0.0.1:3636/r/11111111-1111-4111-8111-111111111111",
    placed: 0,
    unplaced: 0,
    htmlLooks: [{ path: "old.html", look: "emend", colorScheme: "light" }],
  };
  expect(PublishResponse.parse(response).htmlLooks).toEqual([
    { path: "old.html", look: "recense", colorScheme: "light" },
  ]);
});

test("publish keeps dropped pin notices and ignores a malformed list", () => {
  const response = {
    reviewId: "11111111-1111-4111-8111-111111111111",
    revision: 1,
    url: "http://127.0.0.1:3636",
    placed: 0,
    unplaced: 0,
    unrendered: [],
  };
  const first = { path: "shot.png", pin: 1, reason: "outside" };
  const droppedPins = [first, { ...first, pin: 2 }, { path: "tiny.png", pin: 1, reason: "unsized" }];
  expect(PublishResponse.parse({ ...response, droppedPins }).droppedPins).toEqual(droppedPins);
  for (const invalid of [
    [...droppedPins, { ...first, reason: "unsized" }],
    [{ ...first, reason: "unknown" }],
    [{ ...first, pin: 0 }],
    [{ ...first, pin: 10 }],
    Array(451).fill(first),
  ]) {
    expect(PublishResponse.parse({ ...response, droppedPins: invalid })).toStrictEqual(response);
  }
});
