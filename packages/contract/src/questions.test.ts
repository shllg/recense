import { expect, test } from "vitest";
import {
  AddCommentRequest,
  ANSWER_LINE_CHARS,
  AnswerInput,
  answerLine,
  BlockId,
  CreateThreadRequest,
  EditCommentRequest,
  effectiveQuestionOptions,
  FileView,
  HandoffAnswer,
  HandoffComment,
  HISTORICAL_ANSWER_CHOICES_FEATURE,
  InboxItem,
  ItemQueryDefinition,
  itemKind,
  LIMITS,
  MODE_LABELS,
  PublishFile,
  PublishManifest,
  PublishRequest,
  parseQuestionSet,
  QUESTIONS_FEATURE,
  Question,
  QuestionOption,
  QuestionSet,
  QuestionSetView,
  QuestionSlug,
  questionFingerprint,
  ReplyRequest,
  RevisionView,
  StoredAnswer,
  Target,
  ThreadView,
  WaitResult,
  YES_NO_OPTIONS,
} from "./index.ts";

const prompt = "Which format should the sample export use?";
const csv = { id: "csv", label: "CSV" };
const json = { id: "json", label: "JSON" };
const pick: Question = { id: "format", prompt, type: "one", options: [csv, json] };
const yesNo: Question = { id: "headers", prompt: "Include headers?", type: "yes-no" };
const free: Question = { id: "details", prompt: "Any details?", type: "text" };
const set = { version: 1, questions: [pick, yesNo, free] };
const target = { kind: "question", path: "round.json", questionId: "format" };
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

test("a strict versioned set carries one to fifty questions with stable, unique ids", () => {
  expect(QUESTIONS_FEATURE).toBe("questions");
  expect(HISTORICAL_ANSWER_CHOICES_FEATURE).toBe("historical-answer-choices");
  expect(QuestionSet.parse(set)).toEqual(set);
  for (const id of ["0", "constructor", `a${"-".repeat(63)}`]) expect(QuestionSlug.parse(id)).toBe(id);
  for (const id of ["", "-a", "A", "two words", "a_b", "a".repeat(65)])
    expect(QuestionSlug.safeParse(id).success).toBe(false);
  const questions = Array.from({ length: 50 }, (_, i) => ({ ...free, id: String(i) }));
  expect(QuestionSet.parse({ version: 1, questions }).questions).toHaveLength(50);
  for (const change of [{ questions: [] }, { questions: [...questions, free] }, { version: 2 }, { extra: 0 }])
    expect(QuestionSet.safeParse({ ...set, ...change }).success).toBe(false);
  const repeated = QuestionSet.safeParse({ ...set, questions: [...set.questions, pick] });
  expect(repeated.error?.issues[0]?.path).toEqual(["questions", 3, "id"]);
  expect(Question.safeParse({ ...free, extra: true }).success).toBe(false);
  expect(Question.safeParse({ ...free, type: "number" }).success).toBe(false);
});

test("prompts and labels are bounded single lines and preserve well-formed plain text", () => {
  for (const text of ["", "  ", "x\r", "x\n", "x\u2028", "x\u2029", "x\ud800"]) {
    expect(Question.safeParse({ ...free, prompt: text }).success).toBe(false);
    expect(QuestionOption.safeParse({ ...csv, label: text }).success).toBe(false);
  }
  for (const [schema, field, limit, base] of [
    [Question, "prompt", 300, free],
    [QuestionOption, "label", 120, csv],
  ] as const) {
    for (const text of ["🍏".repeat(limit / 2), "<sample>"])
      expect(schema.parse({ ...base, [field]: text })).toHaveProperty(field, text);
    expect(schema.safeParse({ ...base, [field]: "a".repeat(limit + 1) }).success).toBe(false);
  }
});

test.each(["one", "many"])("%s requires two to six distinct options and at most one recommendation", (type) => {
  const options = Array.from({ length: 6 }, (_, i) => ({ id: String(i), label: String(i) }));
  expect(Question.parse({ ...pick, type, options })).toHaveProperty("options", options);
  expect(
    Question.parse({ ...pick, type, options: [csv, { ...json, recommended: true }] }).options?.[1]?.recommended,
  ).toBe(true);
  for (const invalid of [
    undefined,
    [],
    [csv],
    [...options, csv],
    [csv, csv],
    [
      { ...csv, recommended: true },
      { ...json, recommended: true },
    ],
    [csv, { ...json, recommended: false }],
    [csv, { ...json, extra: true }],
    [csv, { ...json, id: "-bad" }],
  ]) {
    const result = QuestionSet.safeParse({ version: 1, questions: [free, { ...pick, type, options: invalid }] });
    expect(result.error?.issues[0]?.path.slice(0, 3)).toEqual(["questions", 1, "options"]);
  }
});

test("yes-no and text omit options and have fixed effective choices", () => {
  expect(YES_NO_OPTIONS).toEqual([
    { id: "yes", label: "Yes" },
    { id: "no", label: "No" },
  ]);
  expect(effectiveQuestionOptions(yesNo)).toEqual(YES_NO_OPTIONS);
  expect(effectiveQuestionOptions(free)).toEqual([]);
  expect(effectiveQuestionOptions(pick)).toEqual([csv, json]);
  for (const question of [free, yesNo])
    for (const options of [[], [csv, json]]) expect(Question.safeParse({ ...question, options }).success).toBe(false);
});

test("intro and context each use the UTF-8 writeup section limit", () => {
  const text = "é".repeat(LIMITS.writeupSectionBytes / 2);
  for (const input of [
    (s: string) => ({ ...set, intro: s }),
    (s: string) => ({ ...set, questions: [{ ...free, context: s }] }),
  ]) {
    expect(QuestionSet.safeParse(input(text)).success).toBe(true);
    expect(QuestionSet.safeParse(input(`${text}a`)).success).toBe(false);
  }
});

test("the complete source file is byte-limited before decoding or parsing", () => {
  const bytes = new Uint8Array(LIMITS.questionSetBytes).fill(32);
  bytes.set(encode(set));
  expect(parseQuestionSet(bytes, new Set())).toEqual(set);
  expect(() => parseQuestionSet(new Uint8Array(LIMITS.questionSetBytes + 1), new Set())).toThrow(RangeError);
  expect(() => parseQuestionSet(encode("malformed set"), new Set())).toThrow();
});

test("a question topic is validated against the manifest declaring its file", () => {
  const bytes = encode({ ...set, questions: [{ ...free, topic: "export" }] });
  expect(parseQuestionSet(bytes, new Set(["export"])).questions[0]?.topic).toBe("export");
  expect(() => parseQuestionSet(bytes, new Set())).toThrow(
    expect.objectContaining({
      issues: [expect.objectContaining({ path: ["questions", 0, "topic"], message: expect.stringContaining(free.id) })],
    }),
  );
  expect(Question.safeParse({ ...pick, topic: "bad topic" }).success).toBe(false);
});

test("the fingerprint covers the prompt, type and ordered effective option ids and labels", async () => {
  const hash = await questionFingerprint(pick);
  expect(hash).toMatch(/^[a-f0-9]{64}$/);
  expect(
    await questionFingerprint({
      ...pick,
      context: "More.",
      id: "another",
      topic: "export",
      options: [{ ...csv, recommended: true }, json],
    }),
  ).toBe(hash);
  for (const patch of [
    { prompt: "Another format?" },
    { type: "many" as const },
    { options: [json, csv] },
    { options: [csv, { ...json, id: "other" }] },
    { options: [{ ...csv, label: "Comma separated" }, json] },
  ])
    expect(await questionFingerprint({ ...pick, ...patch })).not.toBe(hash);
});

const writeup = { overview: "", tldr: "", decisions: null, topics: {} };
const file = {
  role: "questions",
  path: target.path,
  oldPath: null,
  flag: null,
  newBlob: "a".repeat(64),
  oldBlob: null,
};
const manifest = { version: 1, title: "Export", files: [file], topics: [], writeup };
const publish = { ...manifest, repo: null, reviewKey: "b".repeat(64), base: null, head: null, branch: null };

test("a questions-only publish needs no main doc and accepts one set in its own namespace", () => {
  for (const [schema, input] of [
    [PublishRequest, publish],
    [PublishManifest, manifest],
  ] as const) {
    expect(schema.parse(input).files[0]?.role).toBe("questions");
    expect(schema.safeParse({ ...input, main: file.path }).error?.issues[0]?.path).toEqual(["main"]);
    expect(
      schema.safeParse({ ...input, files: [file, { ...file, path: "second.json" }] }).error?.issues[0]?.path,
    ).toEqual(["files", 1, "role"]);
    const html = { ...file, role: "doc", path: "same.html", assets: [] };
    const shared = { ...file, path: html.path };
    expect(schema.safeParse({ ...input, files: [html, shared], main: html.path }).success).toBe(true);
  }
  for (const fields of [
    { title: "Doc" },
    { notes: [] },
    { view: "source" },
    { assets: [] },
    { parent: "doc.html" },
    { flag: "binary" },
    { image: { old: null, new: { blob: file.newBlob } } },
    { newBlob: null },
    { oldBlob: file.newBlob },
  ])
    expect(PublishFile.safeParse({ ...file, ...fields }).success).toBe(false);
});

const id = "11111111-1111-4111-8111-111111111111";
test("a questions file is accepted on publish and excluded from the revision's file list", () => {
  const row = {
    ...file,
    id,
    order: 0,
    hasOld: false,
    hasNew: true,
    status: null,
    topic: null,
    mediaType: "application/json",
  };
  expect(PublishFile.parse(file).role).toBe("questions");
  expect(FileView.shape.role.options).toEqual(["diff", "doc", "asset"]);
  expect(RevisionView.shape.files.safeParse([row]).error?.issues[0]?.path).toEqual([0, "role"]);
});

test("the revision serves rendered blocks, plain labels and a per-question open status", () => {
  const block = {
    section: "context",
    id: "context-1234abcd",
    kind: "paragraph",
    html: "<p>Use a sample.</p>",
    text: "Use a sample.",
  };
  const question = { ...pick, context: [block], open: true };
  const view = { version: 1, path: target.path, intro: [block], questions: [question, { ...free, open: false }] };
  expect(RevisionView.shape.questionSet.parse(view)).toEqual(view);
  const futureQuestion = { ...question, extra: true, options: [{ ...csv, extra: true }, json] };
  expect(RevisionView.shape.questionSet.parse({ ...view, questions: [futureQuestion] })?.questions).toEqual([question]);
  expect(RevisionView.shape.questionSet.parse(undefined)).toBeUndefined();
  for (const patch of [
    { intro: "raw Markdown" },
    { questions: [free] },
    { questions: [{ ...question, context: "raw" }] },
    { questions: [question, question] },
  ])
    expect(QuestionSetView.safeParse({ ...view, ...patch }).success).toBe(false);
});

test("Ask is a queryable kind and its open count reads older and out-of-range values as null", () => {
  expect(itemKind(InboxItem.shape.kind.parse("ask"))).toEqual({
    key: "ask",
    label: "Ask",
    pluralLabel: "Asks",
    icon: "message-circle-question",
    capabilities: { approve: false, diff: false, send: true },
  });
  const where = { field: "kind", op: "is", values: ["ask"] };
  expect(ItemQueryDefinition.parse({ where, version: 1, sort: "updated", limit: null }).where).toEqual(where);
  for (const count of [0, 1, 50]) expect(InboxItem.shape.openQuestions.parse(count)).toBe(count);
  for (const value of [undefined, null, -1, 51, 0.5, "1"])
    expect(InboxItem.shape.openQuestions.parse(value)).toBeNull();
});

test("question block ids use separate intro and context namespaces", () => {
  for (const id of ["qs-1234abcd", "q-export-1234abcd-2"]) expect(BlockId.parse(id)).toBe(id);
  expect(BlockId.safeParse("q-BAD-1234abcd").success).toBe(false);
});

test("question targets require a relative path and a stable slug", () => {
  expect(Target.parse(target)).toEqual(target);
  for (const patch of [{ path: "../round.json" }, { questionId: "" }, { questionId: "bad id" }])
    expect(Target.safeParse({ ...target, ...patch }).success).toBe(false);
});

test("answer writes require a choice or a note and ordinary comments and replies require text", () => {
  const choices = ["csv", "json", "a", "b", "c", "d"];
  expect(AnswerInput.parse({ choices })).toEqual({ choices });
  for (const answer of [
    { choices: [...choices, "e"] },
    { choices: ["csv", "csv"] },
    { choices: ["?"] },
    { choices, extra: true },
  ])
    expect(AnswerInput.safeParse(answer).success).toBe(false);
  for (const schema of [CreateThreadRequest, AddCommentRequest, EditCommentRequest]) {
    const common = { revision: 1, target };
    for (const fields of [
      { choices: ["csv"], body: "" },
      { choices: [], body: "Another format" },
    ]) {
      const { choices, body } = fields;
      expect(schema.parse({ ...common, body, answer: { choices } }).body).toBe(body);
    }
    for (const invalid of [
      { body: "" },
      { body: "", answer: { choices: [] } },
      { body: "  ", answer: { choices: [] } },
      { body: "\ud800", answer: { choices } },
      { body: "a".repeat(LIMITS.commentBodyChars + 1), answer: { choices } },
    ])
      expect(schema.safeParse({ ...common, ...invalid }).success).toBe(false);
  }
  for (const schema of [AddCommentRequest, EditCommentRequest]) {
    expect(schema.safeParse({ body: "", answer: { choices: ["csv"] } }).success).toBe(false);
    expect(schema.safeParse({ body: "Ordinary note" }).success).toBe(true);
  }
  expect(CreateThreadRequest.safeParse({ revision: 1, target, body: "No answer" }).success).toBe(false);
  expect(
    CreateThreadRequest.safeParse({ revision: 1, target: { kind: "review" }, body: "Text", answer: { choices } })
      .success,
  ).toBe(false);
  expect(ReplyRequest.safeParse({ outcome: "held", body: "", answer: { choices } }).success).toBe(false);
});

const placement = { status: "unplaced", reason: "block-gone" };
const picked = { choices: [], dropped: [csv] };
const handoff = { questionChanged: true, questionId: pick.id, prompt, type: pick.type, ...picked, note: "" };

test("thread and wait responses ignore additive fields on answers and their choices", () => {
  const answer = { choices: [csv], dropped: [json] };
  const future = { choices: [{ ...csv, extra: true }], dropped: [{ ...json, extra: true }], extra: true };
  const comment = { id, author: "user", body: "", sent: true, sentOn: 1 };
  const thread = { id, createdOn: 1, target, state: "sent", placement, comments: [{ ...comment, answer: future }] };
  expect(ThreadView.parse(thread).comments[0]?.answer).toEqual(answer);

  const history = [{ author: "user", body: "", answer: future }];
  const sent = { id, threadId: id, target, placement, body: "", answer: { ...handoff, ...future }, history };
  const go = {
    kind: "go",
    reviewId: id,
    deliveryId: id,
    revision: 1,
    sentOn: 1,
    mode: "fix-clear",
    modeLabel: MODE_LABELS["fix-clear"],
    instructions: [],
    approvalSetAside: false,
    comments: [sent],
  };
  expect(WaitResult.parse(go)).toEqual({
    ...go,
    comments: [{ ...sent, answer: { ...handoff, ...answer }, history: [{ author: "user", body: "", answer }] }],
  });
});

test("stored answers reject unknown fields on the answer and on selected or dropped choices", () => {
  const stored = { choices: [csv], dropped: [json], fingerprint: "a".repeat(64) };
  expect(StoredAnswer.parse(stored)).toEqual(stored);
  for (const patch of [
    { extra: true },
    { choices: [{ ...csv, extra: true }] },
    { dropped: [{ ...json, extra: true }] },
  ])
    expect(StoredAnswer.safeParse({ ...stored, ...patch }).success).toBe(false);
});

test("a carried answer with only dropped choices survives thread and hand-off reads", () => {
  const comment = { id, author: "user", body: "", answer: picked, sent: true, sentOn: 1 };
  const thread = { id, createdOn: 1, target, state: "sent", placement, questionChanged: true, comments: [comment] };
  expect(ThreadView.parse(thread)).toEqual(thread);
  expect(ThreadView.safeParse({ ...thread, questionChanged: false }).success).toBe(false);
  expect(ThreadView.safeParse({ ...thread, comments: [{ ...comment, answer: undefined }] }).success).toBe(false);
  for (const fields of [
    { target: { kind: "review" } },
    { comments: [{ ...comment, answer: undefined, body: "Note" }] },
    { target: { kind: "review" }, comments: [] },
  ])
    expect(ThreadView.safeParse({ ...thread, ...fields }).success).toBe(false);
  const history = [{ author: "user", body: "", answer: { choices: [], dropped: [csv] } }];
  const sent = { id, threadId: id, target, placement, body: "", answer: handoff, history };
  expect(HandoffComment.parse(sent)).toEqual(sent);
  for (const patch of [
    { answer: undefined },
    { history: [{ author: "user", body: "" }] },
    { history: [{ ...history[0], author: "agent" }] },
    { body: "Different note" },
    { target: { kind: "review" } },
    { answer: { ...handoff, questionId: "another" } },
  ])
    expect(HandoffComment.safeParse({ ...sent, ...patch }).success).toBe(false);
});

test("client answer lines preserve labels and dropped choices and bound the one-line summary", () => {
  const line = (fields: object) =>
    answerLine(HandoffAnswer.parse({ questionId: pick.id, prompt, type: "one", choices: [], note: "", ...fields }));
  expect(line({ type: "yes-no", choices: [YES_NO_OPTIONS[0]] })).toBe("Yes.");
  expect(line({ choices: [YES_NO_OPTIONS[0]], note: "Keep it." })).toBe("Yes. Note: Keep it.");
  expect(line({ type: "many", choices: [csv, json] })).toBe("CSV, JSON.");
  expect(line({ note: "Use XML." })).toBe("None of the options. Note: Use XML.");
  expect(line({ type: "text", note: "Keep\r\nheaders." })).toBe("Keep headers.");
  expect(line({ choices: [json], dropped: [csv], note: "Keep it." })).toBe(
    "JSON. Set aside after the question changed: CSV. Note: Keep it.",
  );
  expect(line({ ...picked })).toBe("Set aside after the question changed: CSV.");
  expect(line({ type: "many", dropped: [csv, json] })).toBe("Set aside after the question changed: CSV, JSON.");
  const long = line({ type: "text", note: "🍏".repeat(1500) });
  expect(long.length).toBeLessThanOrEqual(ANSWER_LINE_CHARS);
  expect(long.isWellFormed() && long.endsWith("…")).toBe(true);
});
