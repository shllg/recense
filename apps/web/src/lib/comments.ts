import type { ThreadView } from "@recense/contract";

/** Agent replies and second opinions also have sent: false, but only reviewer drafts can be sent or edited. */
export function isUnsentComment(comment: ThreadView["comments"][number]) {
  return comment.author === "user" && !comment.sent;
}
