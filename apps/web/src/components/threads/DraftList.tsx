import { revisionItemKind, type ThreadView, type TopicMeta } from "@recense/contract";
import { Copy, MessageSquare, Pencil, Trash2 } from "lucide-react";
import { type RefObject, use, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AnswerControls } from "../../api/use-answer-write.ts";
import { pendingDraftList, subscribeDraftListRequests, takeDraftListRequest } from "../../lib/draft-list-request.ts";
import { clearDraft, listDrafts, loadDraft, type SavedDraft, subscribeDrafts } from "../../lib/drafts.ts";
import { useCopyText } from "../../lib/use-copy-text.ts";
import { targetLabel } from "../diff/targets.ts";
import { RemovedNeedsYou } from "../reading/RemovedNeedsYou.tsx";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { cn } from "../ui/utils.ts";

function Discard({ draft, className }: { draft: SavedDraft; className?: string }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      icon={Trash2}
      className={cn("any-pointer-coarse:min-h-(--touch-min) any-pointer-coarse:min-w-(--touch-min)", className)}
      onClick={() => clearDraft(draft.key)}
    >
      Discard
    </Button>
  );
}

function UnavailableDraft({ draft, reason }: { draft: SavedDraft; reason: "sent" | "deleted" | "read-only" }) {
  const body = loadDraft(draft.key);
  const state = reason === "read-only" ? "is read-only" : `was ${reason}`;
  const { text, copy, result, status } = useCopyText(body, "text");
  return (
    <>
      <p className="my-2 whitespace-pre-wrap wrap-anywhere text-fg-2 [font:var(--type-body)]">
        <span ref={text}>{body}</span>
      </p>
      <p className="my-2 text-fg-2 [font:var(--type-ui)]">
        {draft.threadId
          ? "This thread was deleted, so this reply can no longer be saved."
          : `This comment ${state}, so this edit can no longer be saved.`}{" "}
        Copy the text if you need it, then discard it.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" icon={Copy} className="any-pointer-coarse:min-h-(--touch-min)" onClick={copy}>
          {result === "copied" ? "Copied" : "Copy text"}
        </Button>
        <Discard draft={draft} />
        <span role="status" className={cn("text-fg-3 [font:var(--type-meta)]", result !== "failed" && "sr-only")}>
          {status}
        </span>
      </div>
    </>
  );
}

export function DraftList({
  reviewId,
  topics,
  threads,
  returnFocus,
  onResume,
}: {
  reviewId: string;
  topics?: TopicMeta[];
  threads?: ThreadView[];
  returnFocus?: RefObject<HTMLElement | null>;
  onResume: (draft: SavedDraft) => void;
}) {
  const [drafts, setDrafts] = useState(() => listDrafts(reviewId));
  const { view, removedRowNote } = use(AnswerControls);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const requested = useSyncExternalStore(subscribeDraftListRequests, () => pendingDraftList(reviewId));
  useEffect(() => {
    const refresh = () => setDrafts(listDrafts(reviewId));
    refresh();
    return subscribeDrafts(refresh);
  }, [reviewId]);
  // A parent can reveal the list without changing its props. Focus after its layout scroll restore.
  useEffect(() => {
    if (!requested) return;
    const heading = headingRef.current;
    if (heading?.closest("[hidden], [inert]")) return;
    if (takeDraftListRequest(reviewId)) heading?.focus();
  });
  if (!drafts.length) return null;
  const threadIds =
    threads && drafts.some((draft) => draft.threadId) ? new Set(threads.map(({ id }) => id)) : undefined;
  const comments = new Map<string, "sent" | "editable" | "read-only">();
  if (threads && drafts.some((draft) => draft.commentId)) {
    for (const thread of threads)
      for (const comment of thread.comments)
        comments.set(comment.id, comment.author !== "user" ? "read-only" : comment.sent ? "sent" : "editable");
  }
  return (
    <section aria-label="Unsaved comments" className="space-y-3">
      <h2 ref={headingRef} tabIndex={-1} className="em-comment-group outline-none">
        Unsaved comments<span>{drafts.length}</span>
      </h2>
      {drafts.map((draft) => {
        if (view && removedRowNote?.key === draft.key && revisionItemKind(view) === "ask")
          return (
            <RemovedNeedsYou
              key={draft.key}
              reviewId={reviewId}
              revision={view.seq}
              noteKey={draft.key}
              returnFocus={drafts.length === 1 && returnFocus ? returnFocus : headingRef}
            />
          );
        const state =
          draft.commentId && threads
            ? (comments.get(draft.commentId) ?? "deleted")
            : draft.threadId && threadIds && !threadIds.has(draft.threadId)
              ? "deleted"
              : "editable";
        const target = draft.target;
        const rowKind =
          target?.kind === "question"
            ? view?.writeup.needsYou?.find((row) => row.question?.id === target.questionId)?.kind
            : undefined;
        const { label, icon } = draft.commentId
          ? { label: "Unsaved edit", icon: Pencil }
          : draft.target
            ? targetLabel(draft.target, topics, rowKind)
            : { label: "Unreadable target", icon: MessageSquare };
        return (
          <article key={draft.key} className="rounded-lg border border-line-1 bg-surface px-3 py-2">
            <div className="em-card__target" title={label}>
              <Icon icon={icon} size={13} />
              <span>{label}</span>
            </div>
            {state !== "editable" ? (
              <UnavailableDraft draft={draft} reason={state} />
            ) : (
              <>
                <p className="my-2 line-clamp-2 whitespace-pre-wrap wrap-anywhere text-fg-2 [font:var(--type-body)]">
                  {loadDraft(draft.key)}
                </p>
                <div className="flex gap-2">
                  {(draft.target || draft.commentId) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="any-pointer-coarse:min-h-(--touch-min) any-pointer-coarse:min-w-(--touch-min)"
                      onClick={() => onResume(draft)}
                    >
                      Resume
                    </Button>
                  )}
                  <Discard draft={draft} />
                </div>
              </>
            )}
          </article>
        );
      })}
    </section>
  );
}
