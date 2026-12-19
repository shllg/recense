import type { ThreadView } from "@recense/contract";
import { type RefObject, useId, useState } from "react";
import { type AnswerEdit, useAnswerLocked, useAnswerWrite } from "../../api/use-answer-write.ts";
import { plural } from "../../lib/count.ts";
import { useReadOnlyReview } from "../../lib/read-only-review.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";

export function answerText(comment: ThreadView["comments"][number]) {
  const dropped = comment.answer?.dropped;
  return [
    comment.answer?.choices.map((c) => c.label).join(", "),
    dropped?.length && `Set aside: ${dropped.map((c) => c.label).join(", ")}`,
    comment.body && `Note: ${comment.body}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

type EarlierAnswersProps = {
  reviewId: string;
  revision: number;
  thread?: ThreadView;
  earlier: ThreadView["comments"];
  returnFocus: RefObject<HTMLElement | null>;
};

export function EarlierAnswers({ reviewId, revision, thread, earlier, returnFocus }: EarlierAnswersProps) {
  if (!earlier.length || thread?.target.kind !== "question") return null;
  const location = { reviewId, revision, target: thread.target, threadId: thread.id };
  return (
    <div className="space-y-2 border-t border-line-1 py-2">
      <p className="m-0 font-medium">
        Also unsent: {earlier.length} earlier {plural(earlier.length, "answer")}
      </p>
      {earlier.map((comment) => (
        <EarlierAnswer key={comment.id} comment={comment} location={location} returnFocus={returnFocus} />
      ))}
    </div>
  );
}

type AnswerProps = {
  location: { reviewId: string; revision: number; target: AnswerEdit["target"]; threadId: string };
  comment: ThreadView["comments"][number];
  returnFocus: EarlierAnswersProps["returnFocus"];
};

function EarlierAnswer(props: AnswerProps) {
  const readOnly = useReadOnlyReview();
  const id = useId();
  const [deleting, setDeleting] = useState<AnswerProps["comment"]>();
  const locked = useAnswerLocked();
  return (
    <div className="flex items-start gap-2">
      <p id={id} className="m-0 min-w-0 flex-1 wrap-anywhere whitespace-pre-wrap text-fg-2">
        {answerText(props.comment)}
      </p>
      {!readOnly && (
        <Button
          size="lg"
          variant="danger"
          aria-describedby={id}
          disabled={locked}
          onClick={() => setDeleting(props.comment)}
        >
          Delete
        </Button>
      )}
      {deleting && !readOnly && <DeleteAnswer {...props} comment={deleting} close={() => setDeleting(undefined)} />}
    </div>
  );
}

function DeleteAnswer({ location, comment, returnFocus, close }: AnswerProps & { close: () => void }) {
  const { write, locked, mutation } = useAnswerWrite(location.reviewId, location.revision);
  const pending = mutation.isPending;
  const [error, setError] = useState<string>();
  const remove = async () => {
    setError(undefined);
    const result = await write({ ...location, comment, source: "comments" }, "delete");
    if (result.error) setError(result.error);
    else close();
  };
  return (
    <Dialog
      open
      title="Delete this answer?"
      description="This cannot be undone. Your other answers will stay."
      returnFocus={returnFocus}
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
      actions={
        <>
          <Button size="lg" variant="ghost" data-autofocus disabled={pending} onClick={close}>
            Cancel
          </Button>
          <Button size="lg" variant="danger" disabled={locked} loading={pending} onClick={() => void remove()}>
            Delete
          </Button>
        </>
      }
    >
      <p className="wrap-anywhere whitespace-pre-wrap">{answerText(comment)}</p>
      {error && <p role="alert">{error}</p>}
    </Dialog>
  );
}
