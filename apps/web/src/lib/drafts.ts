import { Target, type ThreadView } from "@recense/contract";
import { isUnsentComment } from "./comments.ts";
import { answerBaseline, draftAnswer } from "./questions.ts";

const prefix = "recense.draft.";
const instructionPrefix = "recense.instruction.";
const baselinePrefix = "recense.answer-baseline.v1.";
const pendingRead = "saved:";
const editKey = /^recense\.draft\.[^.]+\.edit\./;
const texts = new Map<string, string | null>();
const saving = new Set<string>();
const reviewSaves = new Map<string, number>();
const sending = new Set<string>();
// Progress has no change. A null storage key means another tab cleared all drafts.
type DraftChange = { key: string | null; source: "local" | "storage" };
type DraftListener = (change?: DraftChange) => void;
const listeners = new Set<DraftListener>();
export type SavedDraft = { key: string; target: Target | null; threadId?: string; commentId?: string };

function notify(change?: DraftChange) {
  for (const listener of listeners) listener(change);
}
// The store lives for this tab, including when no composer is mounted.
window.addEventListener("storage", (event) => {
  try {
    if (event.storageArea && event.storageArea !== localStorage) return;
  } catch {
    // A localStorage event still supplies its value when storage access is denied.
  }
  if (event.key === null) texts.clear();
  else if (
    event.key.startsWith(prefix) ||
    event.key.startsWith(instructionPrefix) ||
    event.key.startsWith(baselinePrefix)
  ) {
    texts.set(event.key, event.newValue);
  } else return;
  notify({ key: event.key, source: "storage" });
});

export function draftKey(reviewId: string, target: Target, threadId?: string) {
  const stable = Object.fromEntries(Object.entries(target).sort(([left], [right]) => left.localeCompare(right)));
  return `recense.draft.${reviewId}.${JSON.stringify(stable)}${threadId ? `.reply.${threadId}` : ""}`;
}
export function editDraftKey(reviewId: string, commentId: string) {
  return `${prefix}${reviewId}.edit.${commentId}`;
}
export function instructionKey(reviewId: string) {
  return `${instructionPrefix}${reviewId}`;
}
export function listDrafts(reviewId: string): SavedDraft[] {
  const drafts: SavedDraft[] = [];
  const reviewPrefix = `${prefix}${reviewId}.`;
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key?.startsWith(reviewPrefix)) loadDraft(key);
    }
  } catch {
    /* Storage is optional. */
  }
  for (const [key, body] of texts) {
    if (!key.startsWith(reviewPrefix) || body === null) continue;
    const serialized = key.slice(reviewPrefix.length);
    const edit = /^edit\.([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.exec(serialized);
    if (edit) {
      drafts.push({ key, target: null, commentId: edit[1] });
      continue;
    }
    const reply = /\.reply\.([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.exec(serialized);
    try {
      const target = Target.parse(JSON.parse(reply ? serialized.slice(0, reply.index) : serialized));
      // Emptying a saved note is an edit, just like emptying a comment in Comments.
      if (reply ? body.trim() : body || target.kind === "question") drafts.push({ key, target, threadId: reply?.[1] });
    } catch {
      if (body) drafts.push({ key, target: null });
    }
  }
  return drafts;
}

type Comment = ThreadView["comments"][number];
// Both Resume and a settled read can discover a remote Send or deletion.
export function canResumeEdit(key: string, comment?: Comment): comment is Comment & { sent: false } {
  if (comment && isUnsentComment(comment)) return true;
  if (isCleanEdit(key, comment?.body, comment?.sent)) clearDraft(key);
  return false;
}

// An edit can outlive Send, and an empty card draft can outlive the note it cleared.
export function reconcileDrafts(reviewId: string, threads: ThreadView[]) {
  const drafts = listDrafts(reviewId);
  const comments = new Map<string, Comment>();
  if (drafts.some((draft) => draft.commentId)) {
    for (const thread of threads) for (const comment of thread.comments) comments.set(comment.id, comment);
  }
  for (const { key, target, threadId, commentId } of drafts) {
    if (commentId) {
      const comment = comments.get(commentId);
      if (!canResumeEdit(key, comment)) continue;
      const stored = editMetadata(key);
      if (stored?.startsWith(pendingRead)) {
        // A different note already replaced our write. Require a conflict check.
        if (storageMatchesEdit(key))
          store(baselinePrefix + key, stored === pendingRead + comment.body ? answerBaseline(comment) : null);
      } else if (isCleanEdit(key, comment.body)) {
        const baseline = answerBaseline(comment);
        if (stored !== baseline) store(baselinePrefix + key, baseline);
      }
    } else if (target?.kind === "question" && !threadId && !loadDraft(key) && !isDraftSaving(key)) {
      const thread = threads.findLast((t) => t.target.kind === "question" && t.target.questionId === target.questionId);
      if (!draftAnswer(thread)?.body) clearDraft(key);
    }
  }
}

export function subscribeDrafts(listener: DraftListener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function loadDraft(key: string) {
  if (!texts.has(key)) {
    try {
      const body = localStorage.getItem(key);
      texts.set(key, body);
      // Cache both halves of a restored edit together, before another tab can change them.
      if (body !== null && editKey.test(key)) {
        const name = baselinePrefix + key;
        if (!texts.has(name)) texts.set(name, localStorage.getItem(name));
      }
    } catch {
      /* The in-memory copy remains available without storage. */
    }
  }
  return texts.get(key) ?? "";
}
export function hasDraft(key: string) {
  loadDraft(key);
  return texts.get(key) != null;
}
export function hasDraftText(key: string) {
  return !!loadDraft(key).trim();
}
// A storage event from another tab may still be queued when a blank reply opens.
export function refreshBlankReply(key: string) {
  if (!texts.has(key) || texts.get(key)?.trim()) return;
  texts.delete(key);
  if (hasDraftText(key)) notify();
}
function store(key: string, body: string | null) {
  texts.set(key, body);
  try {
    if (body === null) localStorage.removeItem(key);
    else localStorage.setItem(key, body);
  } catch {
    try {
      localStorage.removeItem(key);
    } catch {
      /* Storage is optional; the latest text remains in memory. */
    }
  }
}
function editMetadata(key: string) {
  loadDraft(key);
  return texts.get(baselinePrefix + key) ?? undefined;
}
export function answerEditBaseline(key: string) {
  const value = editMetadata(key);
  return value?.startsWith(pendingRead) ? undefined : value;
}
function openingBody(key: string) {
  const value = answerEditBaseline(key);
  if (!value) return;
  try {
    const saved: unknown = JSON.parse(value);
    if (!Array.isArray(saved) || saved.length !== 3) return;
    const [body, updatedAt, ids] = saved;
    if (
      typeof body === "string" &&
      (updatedAt === null || typeof updatedAt === "string") &&
      Array.isArray(ids) &&
      ids.every((id) => typeof id === "string")
    )
      return body;
  } catch {
    // Opaque baselines cannot establish the opening body.
  }
}
// A storage event can still be queued. Never replace the cache or clear newer text.
function storageMatchesEdit(key: string) {
  const name = baselinePrefix + key;
  try {
    const text = localStorage.getItem(key);
    const baseline = localStorage.getItem(name);
    return text === (texts.get(key) ?? null) && baseline === (texts.get(name) ?? null);
  } catch {
    return true; // Storage is unavailable. The cache is the only copy.
  }
}
export function isCleanEdit(key: string, body: string | undefined, sent = false) {
  if (isDraftSaving(key) || !hasDraft(key)) return false;
  const text = loadDraft(key);
  const clean = text === body || ((sent || body === undefined) && text === openingBody(key));
  return clean && storageMatchesEdit(key);
}
export function saveDraft(key: string, body: string, baseline?: string) {
  const name = baselinePrefix + key;
  if (baseline !== undefined && texts.get(name) !== baseline) store(name, baseline);
  store(key, body);
  notify({ key, source: "local" });
}
export function clearDraft(key: string) {
  if (editKey.test(key)) store(baselinePrefix + key, null);
  store(key, null);
  notify({ key, source: "local" });
}
export function clearDraftIfUnchanged(key: string, submitted: string) {
  const current = texts.get(key);
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(key);
  } catch {
    /* The in-memory copy remains available without storage. */
  }
  const newer = current != null && current !== submitted ? current : stored;
  if (newer != null && newer !== submitted) {
    // Keep typing that overtook this save. Only the next settled read knows which
    // choices the server kept, including any it removed on this revision.
    if (editKey.test(key)) store(baselinePrefix + key, pendingRead + (submitted.trim() ? submitted : ""));
    if (newer === current) store(key, newer);
    else texts.set(key, newer);
    notify({ key, source: "local" });
    return false;
  }
  clearDraft(key);
  return true;
}
export type UnsavedWork = { saving: boolean; sending: boolean; unstored: boolean };
/**
 * What a reload could lose: a save or a send in flight, or text that only this tab's memory holds
 * because storage could not keep it. Text that localStorage already holds survives a reload.
 */
export function unsavedWork(): UnsavedWork {
  let unstored = false;
  for (const [key, body] of texts) {
    if (!body?.trim()) continue;
    try {
      if (localStorage.getItem(key) === body) continue;
    } catch {
      /* Storage cannot be read, so it cannot be trusted to hold the text. */
    }
    unstored = true;
    break;
  }
  return { saving: saving.size > 0 || reviewSaves.size > 0, sending: sending.size > 0, unstored };
}
export function isDraftSaving(key: string) {
  return saving.has(key);
}
export function isAnyDraftSaving() {
  return saving.size > 0 || reviewSaves.size > 0;
}
export function isReviewDraftSaving(reviewId: string) {
  return (reviewSaves.get(reviewId) ?? 0) > 0;
}
export function isReviewSending(reviewId: string) {
  return sending.has(reviewId);
}
export function beginReviewSend(reviewId: string) {
  if (sending.has(reviewId)) return false;
  sending.add(reviewId);
  notify();
  return true;
}
export function finishReviewSend(reviewId: string) {
  sending.delete(reviewId);
  notify();
}
/** Hold Send through the cache refresh, after the editor's own save has finished. */
export function trackReviewDraftSave(reviewId: string) {
  reviewSaves.set(reviewId, (reviewSaves.get(reviewId) ?? 0) + 1);
  notify();
  return () => {
    const remaining = (reviewSaves.get(reviewId) ?? 1) - 1;
    if (remaining) reviewSaves.set(reviewId, remaining);
    else reviewSaves.delete(reviewId);
    notify();
  };
}
export function beginDraftSave(key: string) {
  if (saving.has(key)) return false;
  saving.add(key);
  notify();
  return true;
}
export function finishDraftSave(key: string) {
  saving.delete(key);
  notify();
}
