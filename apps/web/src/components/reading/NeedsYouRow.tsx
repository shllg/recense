import {
  NEEDS_YOU_OPTIONS,
  type NeedsYouKind,
  needsYouOptions,
  type QuestionOption,
  type ThreadView,
} from "@recense/contract";
import { Check, MessageSquare, Pencil, ThumbsDown, ThumbsUp } from "lucide-react";
import { Fragment, use, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { AnswerControls, type AnswerEdit, useAnswerProblem, useAnswerWrite } from "../../api/use-answer-write.ts";
import { claimDraft, useDraftClaim } from "../../lib/composer-owner.ts";
import { clearDraft, draftKey, hasDraft, loadDraft, subscribeDrafts } from "../../lib/drafts.ts";
import { needsYouTarget } from "../../lib/needs-you.ts";
import { latestSentAnswer, questionDrafts } from "../../lib/question-deck.ts";
import { carriedAnswerReason } from "../../lib/questions.ts";
import { useReadOnlyReview } from "../../lib/read-only-review.ts";
import { focusReadingTarget } from "../../lib/reading-focus.ts";
import { AnswerReplies } from "../questions/AnswerReplies.tsx";
import { EarlierAnswers } from "../questions/EarlierAnswers.tsx";
import { ChangedMarker } from "../status/ChangedMarker.tsx";
import { ThreadStateBadge } from "../status/ThreadStateBadge.tsx";
import { Composer, canRestoreInlineFocus } from "../threads/Composer.tsx";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { cn } from "../ui/utils.ts";

type RowProps = {
  reviewId: string;
  revision: number;
  id: string;
  open: boolean;
  kind: NeedsYouKind;
  options?: QuestionOption[];
  blockIds: string[];
  thread?: ThreadView;
};

// Touch size on the phone and on coarse pointers only, so a desktop card stays easy to scan.
const touch = "max-md:min-h-(--touch-min) any-pointer-coarse:min-h-(--touch-min)";
// Tighter on the phone, so Accept, Decline and Comment share one line at 390px.
const inLine = cn(touch, "max-md:gap-1 max-md:px-2");

function choiceWord(choice?: QuestionOption) {
  if (!choice) return null;
  const thumb = NEEDS_YOU_OPTIONS.find((option) => option.id === choice.id && option.label === choice.label);
  return (
    <p className="m-0 font-medium">
      {thumb ? thumb.id === "yes" ? "Accepted" : "Declined" : <bdi>{choice.label}</bdi>}
    </p>
  );
}

function AnswerWords({ comment }: { comment: ThreadView["comments"][number] }) {
  return (
    <>
      {choiceWord(comment.answer?.choices[0])}
      {comment.body && <p className="m-0 whitespace-pre-wrap">{comment.body}</p>}
      <SetAside comment={comment} />
    </>
  );
}

function SetAside({ comment }: { comment: ThreadView["comments"][number] }) {
  const dropped = comment.answer?.dropped;
  return dropped?.length ? (
    <p className="m-0 text-fg-2">
      Set aside:{" "}
      {dropped.map((c, i) => (
        <Fragment key={c.id}>
          {i > 0 && ", "}
          <bdi>{c.label}</bdi>
        </Fragment>
      ))}
    </p>
  ) : null;
}

export function NeedsYouRow({ reviewId, revision, id, open, kind, options, blockIds, thread }: RowProps) {
  const readOnly = useReadOnlyReview();
  const region = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const { draft, earlier } = questionDrafts(thread);
  const sent = latestSentAnswer(thread);
  const target = needsYouTarget(id);
  const noteKey = draftKey(reviewId, target);
  const claim = useDraftClaim(noteKey, "needs-you");
  const current: AnswerEdit = { target, threadId: thread?.id, comment: draft };
  const savedBody = draft?.body ?? "";
  const dirty = useSyncExternalStore(subscribeDrafts, () => hasDraft(noteKey) && loadDraft(noteKey) !== savedBody);
  const [note, setNote] = useState<AnswerEdit & { refresh?: boolean }>();
  const [changing, setChanging] = useState<{ id: string; focusFirst?: boolean }>();
  const [error, setError] = useState<string>();
  const { locked, write, mutation } = useAnswerWrite(reviewId, revision);
  const { retry, waiting, takeRowFocus } = use(AnswerControls);
  const savedChoice = draft?.answer?.choices[0];
  const offered = needsYouOptions({ kind, options });
  const picked = offered.find((option) => option.id === savedChoice?.id && option.label === savedChoice.label);
  const problem = useAnswerProblem(reviewId, target, savedChoice ? [savedChoice.id] : [], savedChoice?.label);
  const disabled = locked || mutation.isPending || !!problem;
  const text = kind === "answer";
  const describedBy = blockIds.map((block) => `block-${block}`).join(" ");
  const showActions = open || !sent || draft || note || changing?.id === sent.answer.id;
  // Hold the answer the editor started on while the reviewer is typing.
  if (!readOnly && claim && !note) {
    if (sent) setChanging({ id: sent.answer.id });
    setNote(current);
  }
  if (note && !locked && (note.refresh || (!dirty && (note.comment !== draft || note.threadId !== thread?.id)))) {
    if (!dirty && note.comment && note.comment.id !== draft?.id) setNote(undefined);
    else setNote(current);
  }
  useLayoutEffect(() => {
    if (takeRowFocus?.(id)) focusReadingTarget(region.current);
  }, [id, takeRowFocus]);
  useLayoutEffect(() => {
    if (changing?.focusFirst) focusReadingTarget(region.current?.querySelector("button"));
  }, [changing]);
  const closeNote = () => {
    if (canRestoreInlineFocus(editor.current)) focusReadingTarget(opener.current);
    setNote(undefined);
  };
  const save = async (selected: string[], input?: string) => {
    if (disabled) return;
    const body = input === undefined ? savedBody : input.trim() ? input : "";
    const empty = !selected.length && !body;
    if (empty && input === undefined && dirty) {
      setError("Save or discard your note before clearing the last choice.");
      return;
    }
    if (empty && draft?.answer?.dropped?.length) {
      setError(carriedAnswerReason);
      return;
    }
    setError(undefined);
    const local = input === undefined ? undefined : { key: noteKey, text: input };
    const result = await write(note ?? current, empty ? "delete" : { choices: selected, body }, local);
    if (result.error) {
      if (result.conflict) closeNote();
      setError(result.error);
    } else if (note) {
      if (local && !hasDraft(noteKey)) closeNote();
      else if (result.refreshed && !(empty && earlier.length)) {
        // Keep text entered during the write, now against our own updated draft.
        setNote((open) => open && { ...open, refresh: true });
      }
    }
  };
  return (
    <div ref={region} tabIndex={-1} className="mt-2 space-y-2 wrap-anywhere outline-none [font:var(--type-body)]">
      {thread?.questionChanged && <ChangedMarker revision={revision} label="Question changed" />}
      {sent && (
        <>
          <AnswerWords comment={sent.answer} />
          <AnswerReplies replies={sent.replies} />
        </>
      )}
      {readOnly ? (
        draft && <AnswerWords comment={draft} />
      ) : showActions ? (
        <div className="flex flex-wrap items-center gap-2 max-md:gap-x-1.5">
          {offered.map(({ id: choice, label, recommended }) => {
            const pressed = picked?.id === choice;
            return (
              <Button
                key={choice}
                icon={options ? undefined : choice === "yes" ? ThumbsUp : ThumbsDown}
                variant={pressed ? "primary" : "secondary"}
                className={cn(
                  inLine,
                  options &&
                    "relative h-auto min-h-8 max-w-full min-w-(--touch-min) flex-wrap justify-start gap-y-1 py-1.5 text-start whitespace-normal",
                )}
                aria-pressed={pressed}
                aria-describedby={describedBy}
                aria-disabled={disabled}
                onClick={(event) => {
                  if (disabled) return;
                  if (sent) setChanging({ id: sent.answer.id });
                  event.currentTarget.focus({ preventScroll: true });
                  void save(pressed ? [] : [choice]);
                }}
              >
                {options ? <bdi className="min-w-0 wrap-anywhere">{label}</bdi> : label}
                {recommended && (
                  <small className={cn("text-12 font-normal", !pressed && "text-fg-2")}>Recommended</small>
                )}
                {/* On the corner, so that a pick moves no button to another line. */}
                {options && pressed && (
                  <span className="absolute -top-1.5 -right-1.5 flex rounded-full border border-surface bg-inverse p-px text-fg-inverse">
                    <Icon icon={Check} size={12} />
                  </span>
                )}
              </Button>
            );
          })}
          <Button
            ref={opener}
            icon={text || savedBody ? Pencil : MessageSquare}
            // The thumbs rows drop this icon on the phone, where the line has no room for it.
            className={cn(inLine, !text && "max-md:[&>svg]:hidden")}
            variant={text ? "secondary" : "ghost"}
            aria-describedby={describedBy}
            aria-disabled={disabled}
            aria-expanded={!!note}
            onClick={() => {
              if (disabled) return;
              setError(undefined);
              claimDraft(noteKey, "needs-you");
            }}
          >
            {text ? (savedBody ? "Edit answer" : "Write an answer") : savedBody ? "Edit note" : "Comment"}
          </Button>
          {/* Reserve the badge line wherever the choices can wrap. On desktop it takes part of the row gap when last. */}
          <span
            className={cn(
              "inline-flex",
              options
                ? "min-h-5 basis-full items-center md:-mt-1.5 md:[:last-child>&]:-mb-2.5"
                : !text && "max-md:min-h-5 max-md:basis-full",
            )}
          >
            {draft && <ThreadStateBadge state="unsent" />}
          </span>
        </div>
      ) : (
        sent && (
          <Button
            // The ghost padding would indent it from the answer above.
            className={cn(touch, "-ml-3")}
            icon={Pencil}
            variant="ghost"
            aria-describedby={describedBy}
            aria-disabled={disabled}
            onClick={() => {
              if (!disabled) setChanging({ id: sent.answer.id, focusFirst: true });
            }}
          >
            Change answer
          </Button>
        )
      )}
      {!readOnly && !picked && choiceWord(savedChoice)}
      {!readOnly && draft && <SetAside comment={draft} />}
      {!readOnly && !note && savedBody && <p className="m-0 whitespace-pre-wrap">{savedBody}</p>}
      {!readOnly && retry && (
        <div role="alert">
          Could not load the latest feedback.{" "}
          <Button className={touch} disabled={waiting} onClick={retry}>
            Retry
          </Button>
        </div>
      )}
      {!note && error && <p role="alert">{error}</p>}
      {!note && problem && <p role="status">{problem}</p>}
      {!readOnly && note && (
        <div ref={editor}>
          <Composer
            embedded
            surface="needs-you"
            reviewId={reviewId}
            revision={revision}
            target={target}
            rowKind={kind}
            storageKey={noteKey}
            answerNote={{ saved: draft, error, write: (input, selected) => save(selected, input) }}
            returnFocus={() => opener.current}
            onCancel={() => {
              clearDraft(noteKey);
              setError(undefined);
              closeNote();
            }}
            onDismiss={() => {
              if (!locked && loadDraft(noteKey) === savedBody) clearDraft(noteKey);
              closeNote();
            }}
          />
        </div>
      )}
      <EarlierAnswers {...{ reviewId, revision, thread, earlier }} returnFocus={region} />
    </div>
  );
}
