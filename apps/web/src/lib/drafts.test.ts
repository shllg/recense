import type { ThreadView } from "@recense/contract";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answerBaseline } from "./questions.ts";

async function load() {
  vi.resetModules();
  return import("./drafts.ts");
}
beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

test("nothing in flight and nothing typed is no unsaved work", async () => {
  const drafts = await load();
  expect(drafts.unsavedWork()).toEqual({ saving: false, sending: false, unstored: false });
});

test("text that localStorage keeps survives a reload and does not count", async () => {
  const drafts = await load();
  drafts.saveDraft("recense.draft.review.synthetic", "kept");
  expect(localStorage.getItem("recense.draft.review.synthetic")).toBe("kept");
  expect(drafts.unsavedWork().unstored).toBe(false);
  drafts.clearDraft("recense.draft.review.synthetic");
  expect(drafts.unsavedWork().unstored).toBe(false);
});

test("an answer edit and its baseline survive reload together and count as one draft", async () => {
  const drafts = await load();
  const key = drafts.editDraftKey("review", "22222222-2222-4222-8222-222222222222");
  drafts.saveDraft(key, "Typed note", "Original answer");
  const restored = await load();
  expect(restored.listDrafts("review")).toHaveLength(1);
  expect(restored.loadDraft(key)).toBe("Typed note");
  expect(restored.answerEditBaseline(key)).toBe("Original answer");
  restored.clearDraft(key);
  const cleared = await load();
  expect(cleared.hasDraft(key)).toBe(false);
  expect(cleared.answerEditBaseline(key)).toBeUndefined();
});

const answer = {
  id: "22222222-2222-4222-8222-222222222222",
  author: "user" as const,
  sent: false,
  sentOn: null,
  body: "Original",
  answer: { choices: [{ id: "soil", label: "Soil" }], dropped: [{ id: "seed", label: "Seed" }] },
};

test("the old split baseline and either order of the same picks compare alike", async () => {
  const drafts = await load();
  const key = drafts.editDraftKey("review", answer.id);
  drafts.saveDraft(key, "Typed", JSON.stringify(["Original", ["soil"], ["seed"]]));
  const choices = [...answer.answer.dropped, ...answer.answer.choices];
  const baseline = drafts.answerEditBaseline(key);
  expect(baseline).toBe(answerBaseline(answer));
  expect(baseline).toBe(answerBaseline({ ...answer, answer: { choices } }));
  expect(baseline).toBe(answerBaseline({ ...answer, answer: { choices: choices.toReversed() } }));
  expect(baseline).not.toBe(answerBaseline({ ...answer, answer: { choices: answer.answer.choices } }));
});

test("typing into an old clean marker before a refresh makes it an unknown edit", async () => {
  const drafts = await load();
  const key = drafts.editDraftKey("review", answer.id);
  drafts.saveDraft(key, "Original", "");
  drafts.saveDraft(key, "Typed");
  expect(drafts.answerEditBaseline(key)).toBeUndefined();
  drafts.reconcileDrafts("review", []);
  expect(drafts.loadDraft(key)).toBe("Typed");
});

test.each(["Saved", "Replaced"])(
  "typing during a save waits through reload for the saved answer (%s)",
  async (body) => {
    const drafts = await load();
    const key = drafts.editDraftKey("review", answer.id);
    drafts.saveDraft(key, "Typed later", answerBaseline(answer));
    expect(drafts.clearDraftIfUnchanged(key, "Saved")).toBe(false);
    const restored = await load();
    expect(restored.answerEditBaseline(key)).toBeUndefined();
    const saved = { ...answer, body, answer: { choices: answer.answer.choices } };
    const target = { kind: "question", path: "ask.json", questionId: "both" } as const;
    const thread: ThreadView = {
      id: "11111111-1111-4111-8111-111111111111",
      createdOn: 1,
      state: "open",
      target,
      placement: { status: "placed", location: target },
      comments: [saved],
    };
    restored.reconcileDrafts("review", [thread]);
    expect(restored.loadDraft(key)).toBe("Typed later");
    expect(restored.answerEditBaseline(key)).toBe(body === "Saved" ? answerBaseline(saved) : undefined);
  },
);

test("a missing comment releases only a known clean edit after reload", async () => {
  const drafts = await load();
  const key = drafts.editDraftKey("review", answer.id);
  const baseline = answerBaseline(answer);
  for (const [text, stored] of [
    ["", baseline],
    ["Original", undefined],
    ["Original", "malformed"],
  ] as const) {
    drafts.clearDraft(key);
    drafts.saveDraft(key, text, stored);
    const restored = await load();
    restored.reconcileDrafts("review", []);
    expect(restored.hasDraft(key)).toBe(true);
    expect(restored.loadDraft(key)).toBe(text);
  }
  drafts.saveDraft(key, "Original", baseline);
  const restored = await load();
  restored.reconcileDrafts("review", []);
  expect(restored.listDrafts("review")).toEqual([]);
});

test("text that only memory holds counts, until it is cleared or blank", async () => {
  const drafts = await load();
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem: () => {
      throw new Error("quota");
    },
    removeItem: () => {},
  });
  drafts.saveDraft("recense.draft.review.synthetic", "lost on reload");
  expect(drafts.unsavedWork().unstored).toBe(true);
  drafts.saveDraft("recense.draft.review.synthetic", "  ");
  expect(drafts.unsavedWork().unstored).toBe(false);
  drafts.saveDraft("recense.draft.review.synthetic", "again");
  expect(drafts.unsavedWork().unstored).toBe(true);
  drafts.clearDraft("recense.draft.review.synthetic");
  expect(drafts.unsavedWork().unstored).toBe(false);
});

test("text counts when storage cannot be read back", async () => {
  const drafts = await load();
  drafts.saveDraft("recense.draft.review.synthetic", "kept");
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("denied");
    },
  });
  expect(drafts.unsavedWork().unstored).toBe(true);
});

test("a draft save, a review save and a send in flight each count", async () => {
  const drafts = await load();
  expect(drafts.beginDraftSave("recense.draft.review.synthetic")).toBe(true);
  expect(drafts.unsavedWork()).toMatchObject({ saving: true, sending: false });
  drafts.finishDraftSave("recense.draft.review.synthetic");
  expect(drafts.unsavedWork().saving).toBe(false);
  const done = drafts.trackReviewDraftSave("review");
  expect(drafts.unsavedWork().saving).toBe(true);
  done();
  expect(drafts.unsavedWork().saving).toBe(false);
  expect(drafts.beginReviewSend("review")).toBe(true);
  expect(drafts.unsavedWork()).toMatchObject({ saving: false, sending: true });
  drafts.finishReviewSend("review");
  expect(drafts.unsavedWork().sending).toBe(false);
});
