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

function threadWith(comment: ThreadView["comments"][number]): ThreadView {
  const target = { kind: "question", path: "ask.json", questionId: "both" } as const;
  return {
    id: "11111111-1111-4111-8111-111111111111",
    createdOn: 1,
    state: "open",
    target,
    placement: { status: "placed", location: target },
    comments: [comment],
  };
}

test("the baseline records the note, write time and unique option ids across revision views", () => {
  const choices = [...answer.answer.dropped, ...answer.answer.choices];
  const baseline = answerBaseline(answer);
  expect(JSON.parse(baseline)).toEqual(["Original", null, ["seed", "soil"]]);
  expect(baseline).toBe(answerBaseline({ ...answer, answer: { choices } }));
  expect(baseline).toBe(answerBaseline({ ...answer, answer: { choices: choices.toReversed() } }));
  expect(baseline).toBe(answerBaseline({ ...answer, answer: { choices, dropped: answer.answer.dropped } }));
  expect(baseline).not.toBe(answerBaseline({ ...answer, answer: { choices: answer.answer.choices } }));
  const updatedAt = "2026-03-04T05:06:07.123Z";
  expect(JSON.parse(answerBaseline({ ...answer, updatedAt }))).toEqual(["Original", updatedAt, ["seed", "soil"]]);
});

test.each(["", '["Original",["soil"],["seed"]]', '["Original",["seed","soil"]]'])(
  "an unshipped baseline stays opaque and cannot establish a clean edit (%j)",
  async (stored) => {
    const drafts = await load();
    const key = drafts.editDraftKey("review", answer.id);
    drafts.saveDraft(key, "Original", stored);
    expect(drafts.answerEditBaseline(key)).not.toBe(answerBaseline(answer));
    drafts.reconcileDrafts("review", []);
    expect(drafts.loadDraft(key)).toBe("Original");
  },
);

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
    restored.reconcileDrafts("review", [threadWith(saved)]);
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

test.each(["Original", "Sent", "Typed"])(
  "a sent comment releases the opening and sent bodies only (%s)",
  async (text) => {
    const drafts = await load();
    const key = drafts.editDraftKey("review", answer.id);
    const sent = { ...answer, body: "Sent", sent: true, sentOn: 1 };
    drafts.saveDraft(key, text, answerBaseline(answer));
    expect(drafts.canResumeEdit(key, sent)).toBe(false);
    expect(drafts.hasDraft(key)).toBe(text === "Typed");
  },
);

test.each(["draft", "baseline"])(
  "a queued %s event prevents clean clears and rewrites without changing the cache",
  async (changed) => {
    const initial = await load();
    const key = initial.editDraftKey("review", answer.id);
    const name = `recense.answer-baseline.v1.${key}`;
    const baseline = answerBaseline(answer);
    const latest = { ...answer, updatedAt: "2026-01-02T03:04:05.000Z" };
    const otherText = changed === "draft" ? "Typed in another tab" : answer.body;
    const otherBaseline = changed === "baseline" ? answerBaseline({ ...answer, body: "Other" }) : baseline;
    initial.saveDraft(key, answer.body, baseline);
    const drafts = await load();
    expect(drafts.loadDraft(key)).toBe(answer.body);
    localStorage.setItem(key, otherText);
    localStorage.setItem(name, otherBaseline);
    const unchanged = () => {
      expect(localStorage.getItem(key)).toBe(otherText);
      expect(localStorage.getItem(name)).toBe(otherBaseline);
      expect(drafts.loadDraft(key)).toBe(answer.body);
      expect(drafts.answerEditBaseline(key)).toBe(baseline);
    };
    drafts.reconcileDrafts("review", [threadWith(latest)]);
    unchanged();
    expect(drafts.canResumeEdit(key, { ...answer, sent: true, sentOn: 1 })).toBe(false);
    unchanged();
    drafts.reconcileDrafts("review", []);
    unchanged();
  },
);

test("a pending read cannot rewrite another tab's baseline", async () => {
  const drafts = await load();
  const key = drafts.editDraftKey("review", answer.id);
  const name = `recense.answer-baseline.v1.${key}`;
  drafts.saveDraft(key, "Later typing", answerBaseline(answer));
  drafts.clearDraftIfUnchanged(key, "Submitted");
  localStorage.setItem(name, "Newer baseline");
  drafts.reconcileDrafts("review", [threadWith({ ...answer, body: "Submitted" })]);
  expect(localStorage.getItem(name)).toBe("Newer baseline");
  expect(localStorage.getItem(key)).toBe("Later typing");
  expect(drafts.answerEditBaseline(key)).toBeUndefined();
});

test.each([true, false])(
  "a failed storage write protects a clean edit while storage is readable (%s)",
  async (readable) => {
    const drafts = await load();
    vi.stubGlobal("localStorage", {
      getItem: () => {
        if (readable) return null;
        throw new Error("unavailable");
      },
      setItem: () => {
        throw new Error("unavailable");
      },
      removeItem: () => {
        throw new Error("unavailable");
      },
    });
    const key = drafts.editDraftKey("review", answer.id);
    drafts.saveDraft(key, answer.body, answerBaseline(answer));
    expect(drafts.isCleanEdit(key, answer.body)).toBe(!readable);
    drafts.reconcileDrafts("review", []);
    expect(drafts.hasDraft(key)).toBe(readable);
  },
);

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
