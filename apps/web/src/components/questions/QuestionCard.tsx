import type { RenderedBlock } from "@recense/contract";
import { ChevronLeft, Pencil } from "lucide-react";
import { use, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { AnswerControls, type AnswerEdit, useAnswerProblem, useAnswerWrite } from "../../api/use-answer-write.ts";
import { claimDraft } from "../../lib/composer-owner.ts";
import { clearDraft, draftKey, hasDraft, loadDraft, subscribeDrafts } from "../../lib/drafts.ts";
import type { QuestionCardData } from "../../lib/question-deck.ts";
import { answerText, carriedAnswerReason } from "../../lib/questions.ts";
import { useReadOnlyReview } from "../../lib/read-only-review.ts";
import { ignoreShortcutEvent } from "../../lib/shortcuts.ts";
import { BlockView } from "../reading/BlockView.tsx";
import { Composer } from "../threads/Composer.tsx";
import { Button, type ButtonProps } from "../ui/Button.tsx";
import { Kbd } from "../ui/Kbd.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { EarlierAnswers } from "./EarlierAnswers.tsx";
import { PickReasons, QuestionChanged } from "./PickReasons.tsx";
import { type Decision, useQuestionSwipe } from "./use-question-swipe.ts";

function Action({
  phone,
  binding,
  keyLabel,
  hint,
  ...button
}: ButtonProps & { phone: boolean; binding: string; keyLabel?: string; hint: string }) {
  const keys = !phone && !button.disabled;
  return (
    <Tooltip content={keys ? hint : undefined} kbd={keys ? (keyLabel ?? binding) : undefined}>
      <Button {...button} data-question-key={binding} aria-keyshortcuts={keys ? binding : undefined} />
    </Tooltip>
  );
}

export function QuestionCard({
  card: { question, draft, thread, earlier },
  reviewId,
  revision,
  path,
  intro,
  phone,
  position,
  total,
  move,
  resumeNote,
  visible,
}: {
  card: QuestionCardData;
  reviewId: string;
  revision: number;
  path: string;
  intro?: RenderedBlock[];
  phone: boolean;
  position: number;
  total: number;
  move: (index: number) => void;
  resumeNote?: string;
  visible: boolean;
}) {
  const region = useRef<HTMLElement>(null);
  const readOnly = useReadOnlyReview();
  const target = { kind: "question", path, questionId: question.id } as const;
  const noteKey = resumeNote ?? draftKey(reviewId, target);
  const { locked, write } = useAnswerWrite(reviewId, revision);
  const { retry, waiting } = use(AnswerControls);
  const disabled = readOnly || locked;
  const current: AnswerEdit = { target, threadId: thread?.id, comment: draft };
  const savedBody = draft?.body ?? "";
  const dirty = useSyncExternalStore(subscribeDrafts, () => hasDraft(noteKey) && loadDraft(noteKey) !== savedBody);
  const [note, setNote] = useState<(AnswerEdit & { refresh?: "saved" | "deleted" }) | "initial" | undefined>("initial");
  if (visible && !disabled) {
    if (note === "initial") setNote(resumeNote || (question.type === "text" && !savedBody) ? current : undefined);
    // Text typed during our own deletion can start a new answer, but must
    // never replace an earlier answer the deletion reveals.
    else if (note && (note.comment !== draft || note.threadId !== thread?.id || note.refresh)) {
      if (note.comment && note.comment.id !== draft?.id) {
        if (!dirty) setNote(undefined);
        else if (note.refresh === "deleted" && !draft) setNote(current);
      } else if (!dirty || note.refresh) setNote(current);
    }
  }
  const edit = typeof note === "object" ? note : current;
  const noteOpen = visible && !readOnly && !!note && note !== "initial";
  const reasonId = useId();
  const [refusal, setRefusal] = useState<{ choice?: string; reason: string }>();
  const choices = draft?.answer?.choices.map((choice) => choice.id) ?? [];
  const unavailable = useAnswerProblem(reviewId, target, choices);
  const openNote = () => {
    if (!disabled && !swipe.flying.current) setNote(current);
  };
  useLayoutEffect(() => {
    if (visible && !document.activeElement?.closest('[role="tablist"]')) region.current?.focus({ preventScroll: true });
  }, [visible]);
  useLayoutEffect(() => {
    if (noteOpen && !document.activeElement?.closest('[role="tablist"]')) claimDraft(noteKey, "question");
  }, [noteKey, noteOpen]);
  const closeNote = () => {
    setNote(undefined);
    if (!document.activeElement?.closest('[role="tablist"]')) region.current?.focus({ preventScroll: true });
  };
  const swipe = useQuestionSwipe(
    region,
    phone && question.type === "yes-no" && !readOnly && (unavailable ? "later" : "all"),
    locked,
    (direction) => {
      if (direction === "later") next();
      else pick(direction);
    },
  );
  const advance = async (direction: Decision) => {
    if (await swipe.leave(direction)) move(position + 1);
  };
  const save = async (selected: string[], choice?: string, text?: string) => {
    const body = text === undefined ? savedBody : text.trim() ? text : "";
    const local = text === undefined ? undefined : { key: noteKey, text };
    const empty = !selected.length && !body;
    if (empty && choice && dirty) {
      setRefusal({ choice, reason: "Save or discard your note before clearing the last choice." });
      return;
    }
    if (empty && draft?.answer?.dropped?.length) {
      setRefusal({ choice, reason: carriedAnswerReason });
      return;
    }
    setRefusal(undefined);
    const result = await write(edit, empty ? "delete" : { choices: selected, body }, local);
    if (result.error) {
      swipe.reset();
      if (result.conflict) setNote(undefined);
      setRefusal({ choice, reason: result.error });
      return;
    }
    if (noteOpen) {
      if (!local || hasDraft(noteKey))
        setNote((open) => (open ? { ...edit, refresh: empty && !earlier.length ? "deleted" : "saved" } : undefined));
      else closeNote();
    }
    if (choice && !selected.length && body) setRefusal({ reason: "Your note keeps this answer in the summary." });
    if (choice && question.type !== "many" && !noteOpen && result.refreshed)
      await advance(choice === "no" ? "no" : "yes");
    else swipe.reset();
  };
  const pick = (choice: string) => {
    if (disabled || unavailable || swipe.flying.current) {
      swipe.reset();
      return;
    }
    // A focused option loses focus when the write disables it. Keep the next key on the card.
    if (document.activeElement?.matches("[data-question-key]")) region.current?.focus({ preventScroll: true });
    const selected =
      question.type !== "many"
        ? [choice]
        : choices.includes(choice)
          ? choices.filter((id) => id !== choice)
          : [...choices, choice];
    void save(selected, choice);
  };
  const next = () => {
    if (locked || swipe.flying.current) swipe.reset();
    else void advance("later");
  };
  const later = draft ? "Next" : "Later";
  return (
    <section
      ref={region}
      tabIndex={-1}
      {...swipe.handlers}
      onKeyDown={(event) => {
        if (
          phone ||
          !visible ||
          event.target !== document.activeElement ||
          (event.target !== event.currentTarget && !document.activeElement?.matches("button[data-question-key]")) ||
          event.altKey ||
          event.ctrlKey ||
          (event.shiftKey && !/^[1-6]$/.test(event.key)) ||
          event.metaKey ||
          !event.currentTarget.contains(event.target as Node) ||
          ignoreShortcutEvent(event.nativeEvent, { allowRepeat: true })
        )
          return;
        if (
          event.key === "Enter" &&
          event.target !== event.currentTarget &&
          (!locked || document.activeElement?.getAttribute("data-question-key") === "")
        )
          return;
        const key = event.key.toLowerCase() === "n" ? "N" : event.key;
        if (!/^(?:[1-6N]|ArrowLeft|ArrowRight|ArrowUp|Enter|Backspace)$/.test(key)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!locked && !event.repeat)
          event.currentTarget.querySelector<HTMLButtonElement>(`button[data-question-key~="${key}"]`)?.click();
      }}
      aria-label={`Question ${position + 1} of ${total}`}
      className="em-question-card"
    >
      {phone && question.type === "yes-no" && <span ref={swipe.word} aria-hidden="true" className="em-question-word" />}
      <div ref={swipe.scroll} className="em-question-scroll">
        <div ref={swipe.content} className="em-question-content">
          {intro && (
            <div className="text-fg-2 [--fg-reading:var(--fg-2)]">
              {intro.map((block) => (
                <BlockView key={block.id} block={block} />
              ))}
            </div>
          )}
          <h2 className="m-0 [font:var(--type-h1)]">{question.prompt}</h2>
          <QuestionChanged question={question} thread={thread} draft={draft} revision={revision} />
          {question.context?.map((block) => (
            <BlockView key={block.id} block={block} />
          ))}
          {question.options?.map((option, i) => (
            <Action
              phone={phone}
              binding={String(i + 1)}
              hint={question.type === "many" ? "Toggle option" : "Pick option"}
              key={option.id}
              size="lg"
              className="em-question-option"
              aria-pressed={choices.includes(option.id)}
              aria-describedby={refusal?.choice === option.id ? reasonId : undefined}
              disabled={disabled || !!unavailable}
              onClick={() => pick(option.id)}
            >
              {!phone && <Kbd aria-hidden="true">{i + 1}</Kbd>}
              {option.label}
              {option.recommended && <small className="text-fg-2">Recommended</small>}
            </Action>
          ))}
          <PickReasons
            reviewId={reviewId}
            revision={revision}
            questionId={question.id}
            returnFocus={visible ? region : undefined}
          />
          {retry && (
            <div role="alert">
              Could not load the latest feedback.{" "}
              <Button size="lg" disabled={waiting} onClick={retry}>
                Retry
              </Button>
            </div>
          )}
          {refusal && (!phone || !noteOpen) && (
            <p role="status" id={reasonId}>
              {refusal.reason}
            </p>
          )}
          {unavailable && draft && (
            <>
              <p className="whitespace-pre-wrap">{answerText(draft)}</p>
              {!noteOpen && <p role="status">{unavailable}</p>}
            </>
          )}
          {savedBody && !unavailable && !noteOpen && <p className="m-0 whitespace-pre-wrap">{savedBody}</p>}
          {noteOpen ? (
            <Composer
              surface="question"
              reviewId={reviewId}
              revision={revision}
              target={target}
              storageKey={noteKey}
              answerNote={{
                saved: draft,
                error: phone ? refusal?.reason : undefined,
                write: (text, selected) => save(selected, undefined, text),
              }}
              returnFocus={() => region.current}
              onCancel={() => {
                clearDraft(noteKey);
                closeNote();
              }}
              onDismiss={() => {
                if (!locked && loadDraft(noteKey) === savedBody) clearDraft(noteKey);
                closeNote();
              }}
            />
          ) : (
            <Action
              phone={phone}
              binding="N"
              hint="Open the note"
              variant="ghost"
              size="lg"
              icon={Pencil}
              className="self-start"
              disabled={disabled}
              onClick={openNote}
            >
              {savedBody ? "Edit note" : "Add a note"}
            </Action>
          )}
          <EarlierAnswers {...{ reviewId, revision, thread, earlier }} returnFocus={region} />
        </div>
      </div>
      <footer className="em-question-actions">
        <Action
          phone={phone}
          binding="Backspace"
          hint="Previous question"
          variant="ghost"
          size="lg"
          icon={ChevronLeft}
          disabled={!position || locked}
          onClick={() => {
            if (!swipe.flying.current) move(position - 1);
          }}
        >
          Back
        </Action>
        <div className="ml-auto flex gap-2">
          {question.type === "yes-no" && (
            <Action
              phone={phone}
              binding="ArrowLeft"
              keyLabel="←"
              hint="Answer No"
              size="lg"
              aria-pressed={choices.includes("no")}
              disabled={disabled || !!unavailable}
              onClick={() => pick("no")}
            >
              No
            </Action>
          )}
          <Action
            phone={phone}
            binding="ArrowUp Enter"
            keyLabel="↑ / Enter"
            hint="Next question"
            size="lg"
            disabled={locked}
            onClick={next}
          >
            {later}
          </Action>
          {question.type === "yes-no" && (
            <Action
              phone={phone}
              binding="ArrowRight"
              keyLabel="→"
              hint="Answer Yes"
              size="lg"
              aria-pressed={choices.includes("yes")}
              disabled={disabled || !!unavailable}
              onClick={() => pick("yes")}
            >
              Yes
            </Action>
          )}
        </div>
      </footer>
    </section>
  );
}
