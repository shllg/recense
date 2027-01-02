import {
  LIMITS,
  type NeedsYouKind,
  type Placement,
  type Target,
  type ThreadView,
  type TopicMeta,
} from "@recense/contract";
import { Lock } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { mutationMessage } from "../../api/mutations.ts";
import { type AnswerEdit, useAnswerProblem, useAnswerWrite } from "../../api/use-answer-write.ts";
import { useComposerOwner } from "../../lib/composer-owner.ts";
import {
  clearDraft,
  draftKey,
  editDraftKey,
  hasDraft,
  isDraftSaving,
  isReviewSending,
  loadDraft,
  saveDraft,
  subscribeDrafts,
} from "../../lib/drafts.ts";
import { hidesThreadQuote } from "../../lib/hidden-writeup.ts";
import { useLayout } from "../../lib/layout.ts";
import { answerText, carriedAnswerReason } from "../../lib/questions.ts";
import { useReadOnlyReview } from "../../lib/read-only-review.ts";
import { clipText } from "../../lib/selection.ts";
import { useCommentCard } from "../diff/comment-lines.ts";
import { targetLabel } from "../diff/targets.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Sheet } from "../ui/Sheet.tsx";

type AnswerNote = {
  saved?: ThreadView["comments"][number];
  error?: string;
  write: (text: string, choices: string[]) => Promise<void>;
};

function noteLabel(note: AnswerNote, rowKind?: NeedsYouKind) {
  if (rowKind === "answer") return note.saved?.body ? "Edit answer" : "Write an answer";
  return note.saved?.body ? "Edit note" : "Note";
}

export function canRestoreInlineFocus(composer: HTMLElement | null | undefined) {
  const active = document.activeElement;
  return !active || active === document.body || !!composer?.contains(active);
}

export function AnchoredComposer(props: Omit<Parameters<typeof Composer>[0], "variant">) {
  return <Composer {...props} variant="anchored" />;
}

export function Composer(props: Parameters<typeof WritableComposer>[0]) {
  const readOnly = useReadOnlyReview();
  if (readOnly || (props.target.kind === "question" && !props.answerNote && !props.answerEdit)) return null;
  return <WritableComposer {...props} />;
}

function WritableComposer({
  variant = "card",
  reviewId,
  revision,
  target,
  placement,
  topics,
  threadId,
  commentId,
  commentBody,
  answerNote,
  answerEdit,
  rowKind,
  storageKey,
  onSaved,
  onCancel,
  onDismiss,
  returnFocus,
  surface = "reading",
  wrap,
  placeholder = true,
  embedded = false,
  inline = false,
}: {
  variant?: "anchored" | "card";
  reviewId: string;
  revision: number;
  target: Target;
  placement?: Placement;
  topics?: TopicMeta[];
  threadId?: string;
  commentId?: string;
  commentBody?: string;
  answerNote?: AnswerNote;
  answerEdit?: AnswerEdit;
  rowKind?: NeedsYouKind;
  storageKey?: string;
  surface?: string;
  wrap?: (editor: ReactNode) => ReactNode;
  placeholder?: boolean;
  embedded?: boolean;
  /** Render inside an existing sheet without opening or focusing another one. */
  inline?: boolean;
  onSaved?: () => void;
  onCancel?: () => void;
  onDismiss?: () => void;
  returnFocus?: (saved: boolean) => HTMLElement | null;
}) {
  const key = storageKey ?? (commentId ? editDraftKey(reviewId, commentId) : draftKey(reviewId, target, threadId));
  const owner = useComposerOwner(key, surface, target, threadId, commentId, commentBody);
  const phone = useLayout() === "phone";
  const savedKey = useRef<string | null>(null);
  const restored = useRef(false);
  const latestReturnFocus = useRef(returnFocus);
  latestReturnFocus.current = returnFocus;
  useEffect(() => {
    restored.current = false;
    if (!phone || !inline || !owner.owns) return;
    const input = owner.input.current;
    const form = input?.form;
    return () => {
      const restore = latestReturnFocus.current;
      // Passive cleanup runs after the replacement Edit button's ref attaches. An extra microtask
      // lets the sheet's focus trap move lost focus first, obscuring whether this editor owned it.
      if (input && !input.isConnected && !restored.current && canRestoreInlineFocus(form))
        restore?.(savedKey.current === key)?.focus({ preventScroll: true });
    };
  }, [key, phone, inline, owner.owns, owner.input]);
  useLayoutEffect(() => {
    savedKey.current = null;
    if (!phone) return;
    // A successful compare-and-clear can unmount this editor before onSaved,
    // which runs after invalidation. Keep the close reason for Sheet's callback.
    return subscribeDrafts((change) => {
      if (change?.source === "local" && change.key === key && isDraftSaving(key) && !hasDraft(key))
        savedKey.current = key;
    });
  }, [key, phone]);
  const cancel = onCancel
    ? () => {
        savedKey.current = null;
        if (!commentId && !owner.startingText && !loadDraft(key).trim()) clearDraft(key);
        onCancel();
      }
    : undefined;
  if (!owner.owns)
    return placeholder ? (
      <Button variant="ghost" size="sm" data-composer-placeholder onClick={owner.claim} onFocus={owner.claim}>
        {commentId ? "Edit" : threadId ? "Reply" : "Comment"}
      </Button>
    ) : null;
  const editor = (
    <DraftComposer
      key={key}
      inputRef={owner.input}
      onFocus={owner.claim}
      startingText={owner.startingText}
      storageKey={key}
      reviewId={reviewId}
      revision={revision}
      target={target}
      placement={placement}
      topics={topics}
      phone={phone}
      inline={inline}
      variant={embedded && (!phone || inline) ? "embedded" : phone ? "sheet" : variant}
      threadId={threadId}
      commentId={commentId}
      answerNote={answerNote}
      answerEdit={answerEdit}
      rowKind={rowKind}
      onSaved={() => {
        onSaved?.();
        const input = owner.input.current;
        if (phone && inline && input?.isConnected && canRestoreInlineFocus(input.form)) {
          const target = returnFocus?.(true);
          if (target?.isConnected) {
            restored.current = true;
            target.focus({ preventScroll: true });
          }
        }
      }}
      onCancel={cancel}
      onDismiss={onDismiss ?? cancel}
    />
  );
  if (phone && !inline)
    return (
      <Sheet
        side="bottom"
        title={
          answerNote ? noteLabel(answerNote, rowKind) : commentId ? "Edit comment" : threadId ? "Reply" : "New comment"
        }
        open
        initialFocus={owner.input}
        returnFocus={() => returnFocus?.(savedKey.current === key) ?? null}
        onOpenChange={(open) => {
          if (!open && !isDraftSaving(key)) (onDismiss ?? cancel)?.();
        }}
      >
        {editor}
      </Sheet>
    );
  return wrap ? wrap(editor) : editor;
}
function DraftComposer({
  phone,
  inline,
  variant,
  inputRef,
  onFocus,
  startingText,
  storageKey,
  reviewId,
  revision,
  target,
  placement,
  topics,
  threadId,
  commentId,
  answerNote,
  answerEdit,
  rowKind,
  onSaved,
  onCancel,
  onDismiss,
}: {
  phone: boolean;
  inline: boolean;
  variant: "anchored" | "embedded" | "sheet" | "card";
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onFocus: () => void;
  startingText?: string;
  storageKey: string;
  reviewId: string;
  revision: number;
  target: Target;
  placement?: Placement;
  topics?: TopicMeta[];
  threadId?: string;
  commentId?: string;
  answerNote?: AnswerNote;
  answerEdit?: AnswerEdit;
  rowKind?: NeedsYouKind;
  onSaved?: () => void;
  onCancel?: () => void;
  onDismiss?: () => void;
}) {
  const saved = answerNote?.saved ?? answerEdit?.comment;
  const stored = useSyncExternalStore(subscribeDrafts, () =>
    hasDraft(storageKey) ? loadDraft(storageKey) : (saved?.body ?? ""),
  );
  // Post the field as shown, but compare and clear only the draft behind it.
  // Nothing is stored yet: the hint hides but keeps its place, so the buttons stay.
  const suggested = !!startingText && !stored.trim();
  const body = suggested ? startingText : stored;
  const sending = useSyncExternalStore(subscribeDrafts, () => !!commentId && isReviewSending(reviewId));
  const field = useId();
  const [error, setError] = useState<{ message: string; showCurrentAnswer: boolean }>();
  const { mutation, locked, write } = useAnswerWrite(reviewId, revision, storageKey, !!answerEdit || !!answerNote);
  const saving = mutation.isPending || locked || sending;
  const savingRow = !!answerNote && !!rowKind && saving;
  const { label, icon } = targetLabel(target, topics, rowKind);
  const answer = saved?.answer;
  const note = body.trim() ? body : "";
  const choices = answer?.choices.map((choice) => choice.id) ?? [];
  const reason =
    useAnswerProblem(reviewId, target, choices, answer?.choices[0]?.label) ||
    (answer?.dropped?.length && !choices.length && !note ? carriedAnswerReason : undefined);
  const canSave =
    !reason &&
    body.length <= LIMITS.commentBodyChars &&
    note !== saved?.body &&
    (!!note || !!choices.length || (!!answerNote && !!saved));
  const fieldLabel = answerNote
    ? noteLabel(answerNote, rowKind)
    : commentId
      ? "Edit comment"
      : threadId
        ? "Reply"
        : "Comment";
  const saveLabel = answerNote
    ? rowKind === "answer"
      ? "Save answer"
      : "Save note"
    : commentId
      ? "Save changes"
      : "Save comment";
  const shortcut = /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? "⌘↵" : "Ctrl ↵";
  const anchored = variant === "anchored";
  const bare = anchored || variant === "embedded";
  const highlightCard = useCommentCard(null, variant === "card" || anchored ? target : null);
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input || !anchored || CSS.supports?.("field-sizing", "content")) return;
    input.style.height = "auto";
    if (body) input.style.height = `${input.scrollHeight}px`;
    return () => {
      input.style.height = "";
    };
  }, [anchored, body, inputRef]);
  return (
    <form
      ref={highlightCard}
      className={`em-composer ${bare ? "em-composer--inline" : phone ? "em-composer--sheet" : "em-card"}`}
      data-state="draft"
      data-anchored={anchored ? "" : undefined}
      data-reply={variant === "embedded" && !commentId ? "" : undefined}
      data-inline-composer-dismiss={inline && onDismiss ? "" : undefined}
      onKeyDown={(event) => {
        if (event.key === "Escape" && onDismiss && (!phone || inline)) {
          event.preventDefault();
          event.stopPropagation();
          if (!saving && !isDraftSaving(storageKey)) onDismiss();
        }
        if (
          event.key === "Enter" &&
          (event.metaKey || event.ctrlKey) &&
          !event.nativeEvent.isComposing &&
          event.nativeEvent.keyCode !== 229
        ) {
          event.preventDefault();
          event.currentTarget.requestSubmit();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSave || saving || isDraftSaving(storageKey)) return;
        if (answerNote) {
          void answerNote.write(body, choices);
          return;
        }
        if (answerEdit) {
          setError(undefined);
          void write(answerEdit, { body: note, choices }, { key: storageKey, text: stored }).then((result) => {
            if (result.error) setError({ message: result.error, showCurrentAnswer: !!result.current });
            else if (!hasDraft(storageKey)) onSaved?.();
          });
          return;
        }
        mutation.mutate(
          {
            path: commentId
              ? `/api/v1/comments/${encodeURIComponent(commentId)}`
              : threadId
                ? `/api/v1/threads/${encodeURIComponent(threadId)}/comments`
                : `/api/v1/reviews/${encodeURIComponent(reviewId)}/threads`,
            method: commentId ? "PATCH" : "POST",
            body: commentId || threadId ? { body } : { revision, target, body },
            draft: { key: storageKey, text: stored },
          },
          {
            onSuccess: () => {
              if (!hasDraft(storageKey)) onSaved?.();
            },
          },
        );
      }}
    >
      {!bare && (
        <header className="em-card__head">
          <span className="em-card__target em-composer__target" title={label}>
            <Icon icon={icon} size={13} />
            <span>
              {commentId ? "Edit · " : threadId ? "Reply · " : ""}
              {label}
            </span>
          </span>
          <span className="em-card__pill" data-state="draft">
            {answerNote ? fieldLabel : commentId ? "Editing" : threadId ? "Reply" : "New comment"}
          </span>
        </header>
      )}
      <div className="em-card__body">
        {!bare && "quote" in target && !hidesThreadQuote(target, placement) && (
          <p className="em-thread-quote line-clamp-3">
            <mark>{target.quote}</mark>
          </p>
        )}
        <label htmlFor={field} className="sr-only">
          {fieldLabel}
        </label>
        <textarea
          ref={inputRef}
          onFocus={onFocus}
          id={field}
          data-reply-composer={threadId ? true : undefined}
          className="em-composer__input"
          placeholder={
            anchored
              ? "Comment"
              : answerNote
                ? rowKind === "answer"
                  ? "Write an answer"
                  : "Add a note"
                : commentId
                  ? undefined
                  : "Comment. Saved as unsent until you press Send."
          }
          maxLength={LIMITS.commentBodyChars}
          readOnly={sending}
          value={body}
          onChange={(event) => {
            if (commentId && isReviewSending(reviewId)) return;
            const next = clipText(event.target.value, LIMITS.commentBodyChars);
            const clean = !isDraftSaving(storageKey) && next === (saved?.body ?? "");
            if (!commentId && (answerNote || answerEdit) && clean) clearDraft(storageKey);
            else saveDraft(storageKey, next);
          }}
        />
        {answerNote?.error && <p role="alert">{answerNote.error}</p>}
        {error && (
          <div role="alert" className="mt-2 space-y-0.5 text-13">
            <p className="text-danger-fg">{error.message}</p>
            {error.showCurrentAnswer && saved && (
              <p className="wrap-anywhere whitespace-pre-wrap text-fg-2">
                Current answer · {answerText(saved, rowKind)}
              </p>
            )}
          </div>
        )}
        {!answerEdit && mutation.error && <p role="alert">{mutationMessage(mutation.error)}</p>}
        {reason && <p id={`${field}-reason`}>{reason}</p>}
      </div>
      <div className="em-card__foot em-composer__foot">
        {!anchored && (
          <span className={suggested ? "em-composer__hint invisible" : "em-composer__hint"}>
            <Icon icon={Lock} size={12} />
            Draft kept in this browser
          </span>
        )}
        {onCancel && (
          <Button variant="ghost" size={phone ? "lg" : "sm"} disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button
          type="submit"
          variant="primary"
          size={phone ? "lg" : "sm"}
          kbd={phone ? undefined : shortcut}
          aria-label={saveLabel}
          aria-describedby={reason ? `${field}-reason` : undefined}
          aria-disabled={savingRow}
          disabled={!savingRow && (!canSave || saving)}
        >
          {saveLabel}
        </Button>
      </div>
    </form>
  );
}
