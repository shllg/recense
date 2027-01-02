import { type RevisionView, type ThreadView, type TopicMeta, unplacedReason } from "@recense/contract";
import {
  ArrowUpRight,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  EyeOff,
  Link,
  MessageCircle,
  MessageCircleQuestion,
  Pencil,
  Reply,
  RotateCcw,
  Trash2,
  Unlink,
  User,
} from "lucide-react";
import { use, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { mutationMessage } from "../../api/mutations.ts";
import { AnswerControls, useAnswerLocked, useAnswerWrite } from "../../api/use-answer-write.ts";
import { useCommentOffers } from "../../lib/comment-offer.tsx";
import { answeredBefore, isUnsentComment } from "../../lib/comments.ts";
import { claimDraft, useDraftClaim, useEditComposer, useReplyComposer } from "../../lib/composer-owner.ts";
import { contributorOnly } from "../../lib/contributors.ts";
import { plural } from "../../lib/count.ts";
import {
  clearDraft,
  draftKey,
  editDraftKey,
  hasDraft,
  isCleanEdit,
  isReviewSending,
  loadDraft,
  saveDraft,
  subscribeDrafts,
} from "../../lib/drafts.ts";
import { hidesThreadQuote, hidesWriteupBlock } from "../../lib/hidden-writeup.ts";
import { useChangeLevel } from "../../lib/layout-store.ts";
import { answerBaseline, answerTarget, followedLabel, isPickThread, pickLabels } from "../../lib/questions.ts";
import { useReadOnlyReview } from "../../lib/read-only-review.ts";
import { ReviewIssues } from "../../lib/review-issues.ts";
import { useThreadActionFocus } from "../../lib/thread-action-focus.ts";
import { useThreadJump } from "../../lib/thread-jump.ts";
import { type ThreadPlaceOptions, threadPlaceDestination } from "../../lib/thread-places.ts";
import { useThreadForActions } from "../../lib/use-contributor-filter.ts";
import { useThreadResolution } from "../../lib/use-thread-resolution.ts";
import type { ReviewSearch } from "../../router.tsx";
import { useCommentCard } from "../diff/comment-lines.ts";
import { targetLabel } from "../diff/targets.ts";
import { CommentHtml } from "../reading/BlockView.tsx";
import { IssueCards } from "../reading/IssueCards.tsx";
import { useThreadComposer } from "../reading/ThreadComposerContext.ts";
import { ChangedMarker } from "../status/ChangedMarker.tsx";
import { OutcomeBadge } from "../status/OutcomeBadge.tsx";
import { shownThreadState, ThreadStateBadge } from "../status/ThreadStateBadge.tsx";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Icon } from "../ui/Icon.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Menu } from "../ui/Menu.tsx";
import { useToast } from "../ui/Toast.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { cn } from "../ui/utils.ts";
import { Composer } from "./Composer.tsx";
import { ContributorByline } from "./ContributorByline.tsx";

const ADOPT_REPLY = "I agree with this comment. Please address it.";

export type ThreadProps = {
  surface?: "reading" | "comments" | "diff";
  replyInFooter?: boolean;
  reviewId: string;
  revision: number;
  thread: ThreadView;
  changedBlocks: RevisionView["changedBlocks"];
  topics?: TopicMeta[];
  showInPlace?: string;
  expandLinked?: boolean;
  note?: string;
};
export function blockLink(reviewId: string, revision: number, blockId: string, doc?: string) {
  return `/r/${encodeURIComponent(reviewId)}?rev=${revision}&tab=${doc ? `docs&doc=${encodeURIComponent(doc)}` : "writeup"}#block-${encodeURIComponent(blockId)}`;
}
export function threadCommentsLink(reviewId: string, revision: number, threadId: string, reply = false) {
  const id = encodeURIComponent(threadId);
  return `/r/${encodeURIComponent(reviewId)}?rev=${revision}&tab=comments${reply ? `&thread=${id}` : ""}#thread-${id}`;
}

export function threadPlaceLink(
  reviewId: string,
  thread: ThreadView,
  search: ReviewSearch,
  options: ThreadPlaceOptions,
) {
  const destination = threadPlaceDestination(thread, search, options);
  if (!destination) return;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(destination.search))
    if (value !== undefined) params.set(key, String(value));
  return `/r/${encodeURIComponent(reviewId)}?${params}#${encodeURIComponent(destination.hash)}`;
}
export function canReplyToThread(thread: ThreadView) {
  return (
    !isPickThread(thread) && thread.state !== "resolved" && thread.comments.some((comment) => !isUnsentComment(comment))
  );
}

function ThreadActions({
  reviewId,
  revision,
  threadId,
}: Pick<ThreadProps, "reviewId" | "revision"> & { threadId: string }) {
  const {
    actions: { copySpot },
  } = useCommentOffers();
  if (copySpot === undefined) return null;
  return (
    <Menu
      label="Thread actions"
      size="sm"
      items={[
        {
          label: "Copy link",
          icon: Link,
          disabled: !copySpot,
          onSelect: () => copySpot?.({ reviewId, revision, spot: { kind: "thread", threadId } }),
        },
      ]}
    />
  );
}

export function ThreadCard({
  reviewId,
  revision,
  thread,
  changedBlocks,
  topics,
  showInPlace,
  expandLinked,
  note,
  surface = "reading",
  replyInFooter = false,
}: ThreadProps) {
  const readOnly = useReadOnlyReview();
  const issues = use(ReviewIssues);
  const commentsRoot = useRef<HTMLOListElement>(null);
  const location = thread.placement.status === "placed" ? thread.placement.location : null;
  const highlightCard = useCommentCard(thread.id, surface === "diff" ? location : null);
  const cardId = `${surface === "diff" ? "diff-thread" : "thread"}-${thread.id}`;
  const jump = useThreadJump(cardId);
  const question = thread.target.kind === "question" ? thread.target : undefined;
  const { openQuestion } = use(AnswerControls);
  const locked = useAnswerLocked(!!question);
  const key = draftKey(reviewId, thread.target, thread.id);
  const keys = [key, ...thread.comments.filter(isUnsentComment).map((comment) => editDraftKey(reviewId, comment.id))];
  const claim = useDraftClaim(keys, surface);
  const {
    open: requestedReply,
    claimedBy,
    close: closeReply,
    adoptingCard,
    markAdoption,
  } = useReplyComposer(key, replyInFooter);
  const fullThread = useThreadForActions(thread);
  const pick = isPickThread(fullThread);
  const opinion = contributorOnly(fullThread);
  // A saved reply can focus the dismissed card before the refresh moves it into its group.
  useLayoutEffect(() => {
    if (!opinion || thread.state !== "resolved") return;
    return () => {
      const card = document.activeElement;
      if (card?.id !== cardId) return;
      const list = card.closest("[data-comments-list]");
      queueMicrotask(() => {
        if (!list?.isConnected || card.isConnected || document.activeElement !== document.body) return;
        list.querySelector<HTMLElement>(`#${cardId}`)?.focus({ preventScroll: true });
      });
    };
  }, [cardId, opinion, thread.state]);
  const replyOpen =
    !readOnly &&
    !pick &&
    requestedReply &&
    !replyInFooter &&
    (!opinion || thread.state !== "resolved" || claimedBy === "comments");
  const replyButton = useThreadActionFocus(reviewId, thread.id, surface, "reply", replyOpen);
  const [collapse, setCollapsed] = useState(
    () => surface === "comments" && thread.state === "resolved" && !keys.some((key) => loadDraft(key).trim()),
  );
  useEffect(() => {
    if (claim || expandLinked) {
      setCollapsed(false);
    }
  }, [claim, expandLinked]);
  const changed =
    location && "blockId" in location ? changedBlocks.find((change) => change.blockId === location.blockId) : undefined;
  const level = useChangeLevel();
  const showChanged =
    level !== "off" && changed && location && "blockId" in location && answeredBefore(thread, changed.revision);
  const { label, icon } = targetLabel(thread.target, topics, thread.needsYou?.kind);
  const resolved = thread.state === "resolved";
  const collapsed = collapse && resolved && !opinion;
  const hiddenLocation = location?.kind === "writeup-span" && hidesWriteupBlock(location.blockId);
  const hideQuote = hidesThreadQuote(thread.target, thread.placement);
  const addressed = thread.placement.status === "unplaced" && thread.addressedIn !== undefined;
  const passage = thread.needsYou?.text ?? ("quote" in thread.target ? thread.target.quote : undefined);
  const quote = hideQuote ? null : passage !== undefined ? (
    <p className={`em-thread-quote${replyInFooter ? " line-clamp-2" : ""}`}>
      <mark>{passage}</mark>
    </p>
  ) : (surface === "comments" || addressed) &&
    (thread.target.kind === "lines" || thread.target.kind === "source-lines") ? (
    <pre className="em-thread-quote em-thread-quote--code">
      {thread.target.lines.slice(0, 3).join("\n")}
      {thread.target.lines.length > 3 &&
        `\n… ${thread.target.lines.length - 3} more ${plural(thread.target.lines.length - 3, "line")}`}
    </pre>
  ) : null;
  useThreadComposer(replyOpen && !collapsed);
  const canReply = canReplyToThread(fullThread);
  const canResolve = canReply || resolved || (pick && !fullThread.comments.some((comment) => comment.pick?.followed));
  const resolution = useThreadResolution(reviewId, fullThread, !readOnly && !locked && canResolve);
  const answerLink =
    !!question &&
    !!openQuestion &&
    thread.placement.status === "placed" &&
    (!thread.needsYou || surface === "comments");
  return (
    <article
      ref={highlightCard}
      data-thread-card
      data-contributor-only={opinion ? "" : undefined}
      onSubmitCapture={(event) => {
        if (!opinion) return;
        markAdoption(cardId);
        // Keep focus inside the composer when Save becomes disabled.
        const active = document.activeElement;
        if (active instanceof HTMLButtonElement && active.form === event.target)
          active.form.querySelector("textarea")?.focus({ preventScroll: true });
      }}
      tabIndex={-1}
      id={cardId}
      className="em-card em-thread"
      data-state={shownThreadState(thread)}
      data-jump={jump ? "" : undefined}
      data-resolved={resolved ? "" : undefined}
      data-collapsed={collapsed ? "" : undefined}
    >
      <header className="em-card__head em-thread__head">
        <span className="em-card__target" title={label} data-wrap={thread.target.kind === "pdf-page" ? "" : undefined}>
          <Icon icon={icon} size={13} />
          <span>{label}</span>
        </span>
        {showChanged && (
          <a
            className="em-thread__changed"
            href={
              hiddenLocation
                ? readOnly
                  ? `#thread-${thread.id}`
                  : `/r/${encodeURIComponent(reviewId)}?rev=${revision}&tab=writeup#thread-${encodeURIComponent(thread.id)}`
                : readOnly
                  ? `#block-${location.blockId}`
                  : blockLink(
                      reviewId,
                      revision,
                      location.blockId,
                      location.kind === "doc-span" ? location.path : undefined,
                    )
            }
          >
            <ChangedMarker level={level} revision={changed.revision} />
          </a>
        )}
        {opinion ? (
          <span className="em-card__pill">Second opinion</span>
        ) : (
          <ThreadStateBadge state={shownThreadState(thread)} />
        )}
        {surface === "comments" && showInPlace && !showChanged && (
          <IconButton asChild size="sm" icon={ArrowUpRight} label="Show in place">
            <a href={showInPlace}>
              <span className="sr-only">Show in place</span>
            </a>
          </IconButton>
        )}
        {surface === "comments" && resolved && !opinion && (
          <IconButton
            size="sm"
            icon={collapsed ? ChevronDown : ChevronUp}
            label={collapsed ? "Expand thread" : "Collapse thread"}
            aria-expanded={!collapsed}
            onClick={() => setCollapsed(!collapsed)}
          />
        )}
        {!readOnly && <ThreadActions reviewId={reviewId} revision={revision} threadId={thread.id} />}
      </header>
      {note && (
        <div className="flex items-start gap-2 border-b border-line-1 bg-warning-bg px-3 py-2 text-warning-fg [font:var(--type-meta)]">
          <Icon icon={EyeOff} size={14} className="mt-px" />
          <span>{note}</span>
        </div>
      )}
      {collapsed && quote && <div className="em-card__body">{quote}</div>}
      {!collapsed && (
        <>
          {thread.placement.status === "unplaced" && (
            <div
              className={cn(
                "flex items-start gap-2 border-b border-line-1 px-3 py-2 [font:var(--type-meta)]",
                addressed ? "bg-sunken text-fg-2" : "bg-warning-bg text-warning-fg",
              )}
            >
              <Icon icon={addressed ? Check : Unlink} size={14} className="mt-px" />
              <span>
                {addressed ? (
                  <>
                    <span aria-hidden="true">Addressed in rev {thread.addressedIn}</span>
                    <span className="sr-only">Addressed in revision {thread.addressedIn}</span>.
                  </>
                ) : (
                  unplacedReason(thread.target.kind, thread.placement.reason)
                )}
                {!readOnly && thread.createdOn !== revision && (
                  <>
                    {" "}
                    Made on{" "}
                    <a className="underline" href={threadCommentsLink(reviewId, thread.createdOn, thread.id, true)}>
                      revision {thread.createdOn}
                    </a>
                    .
                  </>
                )}
              </span>
            </div>
          )}
          <div className="em-card__body">
            {quote}
            <ol ref={commentsRoot} className="em-thread__comments">
              {thread.comments.map((comment) => (
                <Comment
                  key={comment.id}
                  comment={comment}
                  inlineComposer={replyInFooter}
                  reviewId={reviewId}
                  revision={revision}
                  thread={thread}
                  topics={topics}
                  surface={surface}
                />
              ))}
            </ol>
            {issues && <IssueCards root={commentsRoot} scope="comments" {...issues} />}
            {resolution.error && <p role="alert">{mutationMessage(resolution.error)}</p>}
          </div>
          {!readOnly && (canResolve || replyOpen || answerLink) && (
            <footer className="em-card__foot" data-reply-open={replyOpen ? "" : undefined}>
              {answerLink && !replyOpen && (
                <Button
                  variant="ghost"
                  size="sm"
                  icon={MessageCircleQuestion}
                  className="any-pointer-coarse:min-h-(--touch-min)"
                  onClick={() => openQuestion(question.questionId)}
                >
                  {pick ? "View question" : "Answer on the card"}
                </Button>
              )}
              {canResolve && (
                <div className={replyOpen ? "em-card__foot" : "contents"}>
                  {opinion && canReply && !replyOpen && (
                    <Button size="sm" disabled={locked} onClick={() => claimDraft(key, surface, ADOPT_REPLY)}>
                      Adopt
                    </Button>
                  )}
                  {canReply && !replyOpen && (!replyInFooter || opinion) && (
                    <Button
                      ref={replyButton.ref}
                      variant="ghost"
                      size="sm"
                      icon={Reply}
                      disabled={locked}
                      onClick={() => claimDraft(key, surface)}
                    >
                      Reply
                    </Button>
                  )}
                  {opinion && !resolved ? (
                    <DismissButton resolution={resolution} onDismiss={closeReply} />
                  ) : opinion ? (
                    <RestoreButton resolution={resolution} />
                  ) : (
                    <ResolutionButton
                      resolution={resolution}
                      onClick={resolution.activate}
                      label={resolved ? "Reopen" : "Resolve"}
                    />
                  )}
                </div>
              )}
              {replyOpen && (
                <Composer
                  embedded
                  surface={surface}
                  reviewId={reviewId}
                  revision={revision}
                  target={thread.target}
                  placement={thread.placement}
                  topics={topics}
                  threadId={thread.id}
                  answerEdit={question && { target: question, threadId: thread.id, source: "comments" }}
                  rowKind={thread.needsYou?.kind}
                  onSaved={closeReply}
                  onCancel={closeReply}
                  returnFocus={(saved) => {
                    if (!saved || adoptingCard !== cardId) return replyButton.returnFocus(saved);
                    // The phone sheet closes outside the card and may outlive a regrouping.
                    const active = document.activeElement;
                    if (active instanceof HTMLElement && active !== document.body) return active;
                    return document.getElementById(cardId);
                  }}
                />
              )}
            </footer>
          )}
        </>
      )}
    </article>
  );
}

type Resolution = ReturnType<typeof useThreadResolution>;

function ResolutionButton({
  resolution,
  onClick,
  label,
}: {
  resolution: Resolution;
  onClick: () => void;
  label: "Dismiss" | "Restore" | "Resolve" | "Reopen";
}) {
  return (
    <Tooltip content={resolution.tooltip} kbd={resolution.shortcut.kbd}>
      <Button
        ref={resolution.button}
        variant="ghost"
        size="sm"
        icon={label === "Dismiss" ? undefined : label === "Resolve" ? Check : RotateCcw}
        disabled={resolution.disabled}
        onClick={onClick}
        aria-keyshortcuts={resolution.shortcut["aria-keyshortcuts"]}
      >
        {label}
      </Button>
    </Tooltip>
  );
}

function threadChip(root: ParentNode, card: HTMLElement) {
  return root.querySelector<HTMLElement>(`[data-thread-chip~="${card.id}"]`);
}

async function restoreOpinion(
  resolution: Resolution,
  card: HTMLElement | null | undefined,
  pane: HTMLElement | null | undefined,
  fallback?: HTMLElement,
) {
  const from = document.activeElement;
  if (
    !card ||
    !pane?.isConnected ||
    (from !== document.body &&
      !card.contains(from) &&
      from !== fallback &&
      from !== pane.querySelector("[data-dismissed] > summary"))
  )
    return resolution.undo();

  // The refetch may settle on either side of the commit that moves the card.
  let pending = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    pending = false;
    observer.disconnect();
    document.removeEventListener("focusin", stop, true);
    clearTimeout(timer);
  };
  const focus = () => {
    // A dismissed passage closes its popover. Its chip can represent several threads.
    const restored = pane.querySelector<HTMLElement>(`#${card.id}`) ?? threadChip(pane, card);
    if (!pending || !restored || restored === card || restored.closest("[data-dismissed]")) return;
    stop();
    if (
      pane.isConnected &&
      !restored.closest("[hidden], [inert]") &&
      (document.activeElement === document.body || document.activeElement === from)
    )
      restored.focus();
  };
  const observer = new MutationObserver(focus);
  document.addEventListener("focusin", stop, true);
  observer.observe(pane, { childList: true, subtree: true, attributeFilter: ["data-thread-chip"] });
  try {
    await resolution.undo();
    // A hidden or unmounted surface may never receive a replacement.
    if (pending) timer = setTimeout(stop, 1000);
  } catch (error) {
    stop();
    throw error;
  }
}

function RestoreButton({ resolution }: { resolution: Resolution }) {
  const restore = () => {
    const card = resolution.button.current?.closest<HTMLElement>("[data-thread-card]");
    const list = card?.closest<HTMLElement>("[data-comments-list]");
    // The card displays the mutation error.
    void restoreOpinion(resolution, card, list).catch(() => {});
  };
  return <ResolutionButton resolution={resolution} onClick={restore} label="Restore" />;
}

function DismissButton({ resolution, onDismiss }: { resolution: Resolution; onDismiss: () => void }) {
  const toast = useToast();
  const dismiss = async () => {
    const card = resolution.button.current?.closest<HTMLElement>("[data-thread-card]");
    // The phone sheet is portalled outside the reader. Its chip still belongs to the reading column.
    const chip = card?.closest("[data-reading-thread-sheet]") ? threadChip(document, card) : null;
    const pane = (chip ?? card)?.closest<HTMLElement>(
      "[data-comments-list], .em-html-doc, .em-reading-column, [data-diff-scroll], [role=dialog]:not([data-reading-thread-popover]), [data-reading-scroll]",
    );
    const cards = pane?.querySelectorAll<HTMLElement>("section > [data-thread-card]");
    const index = card && cards ? Array.from(cards).indexOf(card) : -1;
    const neighbour = index < 0 ? undefined : (cards?.[index + 1] ?? cards?.[index - 1]);
    try {
      // The refresh can unmount this card before a per-call mutation callback could run.
      await resolution.dismiss();
      onDismiss();
    } catch {
      return; // The card displays the mutation error.
    }
    // The sheet returns focus to the column itself when its chip disappears.
    let fallback = chip && pane ? pane : undefined;
    let undone = false;
    toast.show({
      title: "Comment dismissed",
      action: {
        label: "Undo",
        onSelect: () => {
          undone = true;
          void restoreOpinion(resolution, card, pane, fallback).catch((error) =>
            toast.show({ tone: "danger", title: mutationMessage(error) }),
          );
        },
      },
    });
    if (chip) return;
    requestAnimationFrame(() => {
      if (
        undone ||
        !pane?.isConnected ||
        (document.activeElement !== document.body && !card?.contains(document.activeElement))
      )
        return;
      fallback = neighbour?.isConnected
        ? neighbour
        : (pane.querySelector<HTMLElement>("[data-dismissed] > summary") ?? pane);
      if (!fallback.hasAttribute("tabindex") && fallback.tabIndex < 0) fallback.tabIndex = -1;
      fallback.focus({ preventScroll: true });
    });
  };
  return <ResolutionButton resolution={resolution} onClick={dismiss} label="Dismiss" />;
}

function Comment({
  comment,
  inlineComposer,
  reviewId,
  revision,
  thread,
  topics,
  surface = "reading",
}: {
  comment: ThreadView["comments"][number];
  inlineComposer: boolean;
} & Pick<ThreadProps, "reviewId" | "revision" | "thread" | "topics" | "surface">) {
  const readOnly = useReadOnlyReview();
  const key = editDraftKey(reviewId, comment.id);
  const draftExists = useSyncExternalStore(subscribeDrafts, () => hasDraft(key));
  const { open: editOpen, close: closeEdit } = useEditComposer(key);
  const editing = draftExists && editOpen;
  const [deleting, setDeleting] = useState<typeof comment>();
  const [deleteError, setDeleteError] = useState<string>();
  const editButton = useThreadActionFocus(reviewId, thread.id, surface, comment.id, editing);
  const question = answerTarget(thread);
  const { mutation, locked, write } = useAnswerWrite(reviewId, revision, key, !!question);
  const remove = () => {
    if (!deleting) return;
    if (question) {
      void write({ target: question, threadId: thread.id, comment: deleting, source: "comments" }, "delete").then(
        (result) => {
          if (result.error) setDeleteError(result.error);
          else setDeleting(undefined);
        },
      );
      return;
    }
    mutation.mutate(
      {
        path: `/api/v1/comments/${encodeURIComponent(comment.id)}`,
        method: "DELETE",
        deleteDraft: key,
      },
      { onSuccess: () => setDeleting(undefined) },
    );
  };
  const agent = comment.author === "agent";
  const contributor = comment.contributor;
  const editable = !readOnly && isUnsentComment(comment);
  useThreadComposer(editable && editing);
  return (
    <li className="em-comment" data-agent={agent ? "" : undefined}>
      <span className="em-comment__avatar">
        <Icon icon={contributor ? MessageCircle : agent ? Bot : User} size={13} />
      </span>
      <header className="em-comment__head">
        <span className="em-comment__name min-w-0 max-w-full">
          {contributor ? <ContributorByline contributor={contributor} /> : agent ? "Agent" : "You"}
        </span>
        {agent && comment.outcome && <OutcomeBadge outcome={comment.outcome} />}
        {editable && (
          <span className="ml-auto flex gap-0.5">
            {!editing && (
              <IconButton
                ref={editButton.ref}
                label="Edit"
                icon={Pencil}
                size="sm"
                disabled={mutation.isPending || locked}
                onClick={() => {
                  if (isReviewSending(reviewId)) return;
                  if (!hasDraft(key)) saveDraft(key, comment.body, answerBaseline(comment));
                  claimDraft(key, surface);
                }}
              />
            )}
            <IconButton
              label="Delete"
              icon={Trash2}
              size="sm"
              disabled={mutation.isPending || locked}
              onClick={() => {
                setDeleteError(undefined);
                setDeleting(comment);
              }}
            />
            <Dialog
              open={!!deleting}
              onOpenChange={(open) => {
                if (!open && !mutation.isPending) setDeleting(undefined);
              }}
              title={question || comment.answer ? "Delete this answer?" : "Delete this comment?"}
              description="It has not been sent yet. This cannot be undone."
              actions={
                <>
                  <Button data-autofocus disabled={mutation.isPending} onClick={() => setDeleting(undefined)}>
                    Cancel
                  </Button>
                  <Button variant="danger" disabled={mutation.isPending || locked} onClick={remove}>
                    Delete
                  </Button>
                </>
              }
            >
              {deleteError && <p role="alert">{deleteError}</p>}
              {!question && mutation.error && <p role="alert">{mutationMessage(mutation.error)}</p>}
            </Dialog>
          </span>
        )}
      </header>
      <div>
        {comment.pick && (
          <div className="flex flex-wrap items-center gap-2">
            <bdi className="font-medium">{pickLabels(comment.pick)}</bdi>
            {comment.pick.questionChanged && <ChangedMarker revision={revision} label="Question changed" />}
            {comment.pick.followed && <span>{followedLabel(comment.pick)}</span>}
          </div>
        )}
        {comment.author === "user" && comment.answer && (
          <>
            {comment.answer.choices.length > 0 && (
              <p>Answer: {comment.answer.choices.map((choice) => choice.label).join(", ")}</p>
            )}
            {!!comment.answer.dropped?.length && (
              <p>Set aside: {comment.answer.dropped.map((choice) => choice.label).join(", ")}</p>
            )}
          </>
        )}
        {editable && editing ? (
          <Composer
            embedded
            inline={inlineComposer}
            surface={surface}
            reviewId={reviewId}
            revision={revision}
            target={thread.target}
            placement={thread.placement}
            topics={topics}
            commentId={comment.id}
            commentBody={comment.body}
            answerEdit={question && { target: question, threadId: thread.id, comment, source: "comments" }}
            rowKind={thread.needsYou?.kind}
            onCancel={() => {
              clearDraft(key);
              closeEdit();
            }}
            onDismiss={() => {
              if (isCleanEdit(key, comment.body)) clearDraft(key);
              closeEdit();
            }}
            returnFocus={editButton.returnFocus}
          />
        ) : // A null or absent html is the plain-text fallback.
        !comment.answer && typeof comment.html === "string" ? (
          <CommentHtml html={comment.html} />
        ) : (
          <p className="em-comment__body">{comment.body}</p>
        )}
        {!question && mutation.error && !deleting && <p role="alert">{mutationMessage(mutation.error)}</p>}
      </div>
    </li>
  );
}
