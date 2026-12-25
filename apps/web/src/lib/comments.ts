import type { ThreadView } from "@recense/contract";

/** Agent replies and second opinions also have sent: false, but only reviewer drafts can be sent or edited. */
export function isUnsentComment(comment: ThreadView["comments"][number]) {
  return comment.author === "user" && !comment.sent;
}

/** A later Send only counts once the agent has answered it. */
export function changeAsked(thread: ThreadView) {
  let newestSent = 0;
  let revision: number | undefined;
  for (const comment of thread.comments) {
    if (comment.author === "user" && comment.sentOn !== null) newestSent = Math.max(newestSent, comment.sentOn);
    if (comment.author === "agent") revision = newestSent || undefined;
  }
  if (revision !== undefined) return { on: revision, resolved: thread.state === "resolved" };
}

export function answeredBefore(thread: ThreadView, revision: number) {
  const asked = changeAsked(thread);
  return asked !== undefined && asked.on < revision;
}

/** The caller supplies placements in reading order, once per thread in the run. */
export function changeRequest(threads: ThreadView[], revision: number, open: (thread: ThreadView) => void) {
  const candidates = threads.filter((thread) => answeredBefore(thread, revision));
  const first = candidates.find((thread) => thread.state !== "resolved") ?? candidates[0];
  if (first) return { count: candidates.length, show: () => open(first) };
}
