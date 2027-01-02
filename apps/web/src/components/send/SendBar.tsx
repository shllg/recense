import { type GoMode, LIMITS } from "@recense/contract";
import { Check, Pencil, Send, X } from "lucide-react";
import { type RefObject, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { mutationMessage } from "../../api/mutations.ts";
import { useCommentOffers } from "../../lib/comment-offer.tsx";
import { plural } from "../../lib/count.ts";
import { clearDraft, saveDraft } from "../../lib/drafts.ts";
import { feedbackCount, picksOnQuestions, sendLabel } from "../../lib/questions.ts";
import { useReviewSend } from "../../lib/use-review-send.ts";
import { useShortcut, useShortcutHints } from "../../lib/use-shortcut.tsx";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { inputClass, inputSizes } from "../ui/field.tsx";
import { Icon } from "../ui/Icon.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import type { MenuItem } from "../ui/Menu.tsx";
import { Sheet } from "../ui/Sheet.tsx";
import { Textarea } from "../ui/Textarea.tsx";
import { useToast } from "../ui/Toast.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { cn, focusRing } from "../ui/utils.ts";
import { agentStatusText, HandOverNote, type SendAgent, useHandOver } from "./HandOver.tsx";
import { ModePicker } from "./ModePicker.tsx";
import { ReviewActions, type ReviewLifecycle } from "./ReviewActions.tsx";

const linkButtonClass = cn(
  "border-0 bg-transparent p-0 text-(--fg-link) underline decoration-1 underline-offset-2 [font:inherit] enabled:hover:text-(--fg-link-hover) disabled:cursor-not-allowed disabled:opacity-48",
  focusRing,
);

export function SendBar({
  reviewId,
  revision,
  newestRevision,
  revisionError = false,
  unsentCount,
  unsentAnswers = 0,
  openQuestions = 0,
  approved = false,
  lifecycle,
  agent,
  phone = false,
  headerActions,
  leadingItems,
  revokeItem,
  onActionsOpenChange,
  actionsTrigger,
  onShowDrafts,
}: {
  reviewId: string;
  revision: number | undefined;
  newestRevision: number;
  revisionError?: boolean;
  unsentCount: number;
  unsentAnswers?: number;
  openQuestions?: number;
  approved?: boolean;
  /** Snooze, retire and delete. Without it the bar has no actions menu. */
  lifecycle?: ReviewLifecycle;
  /** Whether an agent waits, and when one last picked up or was released. Without it the bar says nothing about the agent. */
  agent?: SendAgent;
  phone?: boolean;
  headerActions?: HTMLElement | null;
  leadingItems?: MenuItem[];
  revokeItem?: MenuItem;
  onActionsOpenChange?: (open: boolean) => void;
  actionsTrigger?: RefObject<HTMLButtonElement | null>;
  onShowDrafts?: () => void;
}) {
  const retired = lifecycle?.state === "settled";
  const send = useReviewSend({
    reviewId,
    revision,
    newestRevision,
    unsentCount,
    approved,
    retired,
    agent,
    revisionError,
  });
  const {
    mutation,
    mode,
    setMode,
    submitting,
    sending,
    readOnly,
    storageKey,
    instruction,
    unsavedCount,
    pickCount,
    commentSaving,
    unavailable,
    olderReason,
    disabled,
    unsavedReason,
    retiredReason,
    pendingApprovalReason,
    needsYou: { open, total, acceptedRows, openRecommendation },
    sendReason,
    retryFeedback,
  } = send;
  const shortcut = /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? "⌘↵" : "Ctrl ↵";
  const [sheetOpen, setSheetOpen] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const approveTrigger = useRef<HTMLButtonElement>(null);
  const [confirmApprove, setConfirmApprove] = useState(false);
  const sendTrigger = useRef<HTMLButtonElement>(null);
  const slot = !phone && headerActions;
  const [opened, setOpened] = useState(false);
  const desktopInstructions = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const field = desktopInstructions.current;
    if (!field || phone) return;
    field.style.height = "";
    if (!instruction || CSS.supports?.("field-sizing", "content")) return;
    field.style.height = "auto";
    const styles = getComputedStyle(field);
    const border = (Number.parseFloat(styles.borderTopWidth) || 0) + (Number.parseFloat(styles.borderBottomWidth) || 0);
    field.style.height = `${field.scrollHeight + border}px`;
  }, [instruction, phone]);
  const focusDesktop = useRef<HTMLElement | null>(null);
  const formRef = useCallback((node: HTMLFormElement | null) => {
    if (!node) return;
    const surface = node.closest('[role="dialog"]') ?? node;
    // Capture focus before the sheet or bar unmounts, while its control is still active.
    return () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && surface.contains(active)) focusDesktop.current = active;
    };
  }, []);
  const {
    state: { offer },
  } = useCommentOffers();
  const empty =
    unsentCount === 0 &&
    !pickCount &&
    instruction.length === 0 &&
    unsavedCount === 0 &&
    !commentSaving &&
    !retryFeedback;
  const showBar = !slot || !empty || opened || !!mutation.error;
  const canClose = !!slot && empty && (opened || !!mutation.error);
  useEffect(() => {
    if (phone) {
      focusDesktop.current = null;
      return;
    }
    if (sheetOpen) setSheetOpen(false);
    const control = showBar ? desktopInstructions.current : sendTrigger.current;
    const previous = focusDesktop.current;
    if (previous && control && !sending) {
      focusDesktop.current = null;
      if (document.activeElement !== document.body) return;
      if (previous.isConnected && !previous.matches(":disabled") && !previous.closest("[hidden]"))
        previous.focus({ preventScroll: true });
      if (document.activeElement === document.body) (control.disabled ? actionsTrigger?.current : control)?.focus();
    }
  }, [phone, sheetOpen, sending, showBar, actionsTrigger]);
  const toast = useToast();
  const formId = useId();
  const blocked = useId();
  const sendReasonId = useId();
  const sendCountId = useId();
  const revisionStatus = useId();
  const olderReasonId = useId();
  const approveDisabled = disabled || !!pendingApprovalReason || approved;
  const instructionsDisabled = readOnly || sending;
  const focusOnOpen = useRef(false);
  const focusInstructions = () => {
    if (instructionsDisabled || phone) return false;
    if (slot) setOpened(true);
    if (offer) offer.cancel();
    if (!offer && desktopInstructions.current) desktopInstructions.current.focus();
    else focusOnOpen.current = true;
    return true;
  };
  useLayoutEffect(() => {
    if (!offer && showBar && focusOnOpen.current) {
      focusOnOpen.current = false;
      desktopInstructions.current?.focus();
    }
  }, [showBar, offer]);
  const closeBar = () => {
    if (mutation.error) mutation.reset();
    setOpened(false);
    if (sendTrigger.current?.disabled) actionsTrigger?.current?.focus();
    else sendTrigger.current?.focus();
  };
  useShortcut("review.instructions", focusInstructions, { enabled: !instructionsDisabled && !phone });
  useShortcut(
    "review.approve",
    () => {
      const button = approveTrigger.current;
      if (!button || button.disabled) return false;
      button.click();
      return true;
    },
    { enabled: !approveDisabled },
  );
  const approveBlocked = !!pendingApprovalReason && !approved && !retired;
  // When approving stops being possible (a newer revision, comments, another tab, a retirement) the
  // dialog's Approve would do nothing: close it and let the bar show its usual reason.
  const cannotApprove =
    commentSaving ||
    unsavedCount > 0 ||
    revision === undefined ||
    !!olderReason ||
    retired ||
    !!pendingApprovalReason ||
    approved;
  useEffect(() => {
    if (!confirmApprove || !cannotApprove || sending) return;
    if (approved) setApprovedHere(true);
    setConfirmApprove(false);
  }, [confirmApprove, cannotApprove, sending, approved]);
  const statusRef = useRef<HTMLDivElement>(null);
  // After approval, return to the status or header Send. The cached approval may arrive after the dialog closes.
  const [approvedHere, setApprovedHere] = useState(false);
  const showBarReason =
    !!retryFeedback || (phone ? !!(unsavedReason || retiredReason) : !!unsavedReason && !retiredReason && !offer);
  const label = sendLabel(unsentCount, unsentAnswers, pickCount, "Send instructions");
  const changeInstruction = (value: string) => {
    if (readOnly) return;
    if (slot) setOpened(true);
    if (!submitting.current) mutation.reset();
    if (value) saveDraft(storageKey, value);
    else clearDraft(storageKey);
  };
  const changeMode = (value: GoMode) => {
    if (!submitting.current) mutation.reset();
    setMode(value);
  };
  const submit = (kind: "go" | "approve") => {
    // Disabling the submitting control can blur it before the request settles.
    const active = document.activeElement;
    const fromBar = active === sendTrigger.current || active?.closest("[data-bottom-bar]");
    return send.submit(kind, (accepted) => {
      if (kind === "go" && (phone || fromBar) && active instanceof HTMLElement) focusDesktop.current = active;
      if (!accepted || !mounted.current) return;
      if (kind === "go") {
        setOpened(false);
        setSheetOpen(false);
      } else {
        setApprovedHere(true);
        setConfirmApprove(false);
        toast.show({ tone: "success", title: `Approved revision ${revision}` });
      }
    });
  };
  const feedback = mutation.error && (
    <p role="alert" className="m-0 text-13 text-danger-fg">
      {mutationMessage(mutation.error)}
    </p>
  );
  const reason = sendReason && (
    <span id={sendReasonId} className="text-fg-3 [font:var(--type-meta)]">
      {sendReason}
    </span>
  );
  const retry = retryFeedback && (
    <Button variant="ghost" size={phone ? "lg" : "sm"} aria-describedby={sendReasonId} onClick={retryFeedback}>
      Retry
    </Button>
  );
  const olderMessage = olderReason && <span id={olderReasonId}>{olderReason}</span>;
  const describedBy =
    [unavailable && revisionStatus, sendReason && sendReasonId, olderReason && olderReasonId]
      .filter(Boolean)
      .join(" ") || undefined;
  const approvalReason = <span id={blocked}>{pendingApprovalReason}</span>;
  const hint = useShortcutHints();
  const approveHint = phone || approveDisabled ? {} : hint("review.approve");
  const approveTooltip = approveDisabled
    ? [approveBlocked && pendingApprovalReason, retiredReason ?? unsavedReason, unavailable, olderReason]
        .filter(Boolean)
        .join(" ")
    : "Approve this revision";
  const approveButton = (
    <Tooltip content={phone ? undefined : approveTooltip} kbd={approveHint.kbd}>
      <Button
        ref={approveTrigger}
        variant="approve"
        size={phone ? "lg" : "md"}
        className={phone ? "shrink-0" : undefined}
        icon={Check}
        disabled={approveDisabled}
        aria-keyshortcuts={approveHint["aria-keyshortcuts"]}
        aria-describedby={
          [
            approveBlocked && blocked,
            (unsavedReason || retiredReason) && sendReasonId,
            unavailable && revisionStatus,
            olderReason && olderReasonId,
          ]
            .filter(Boolean)
            .join(" ") || undefined
        }
        onClick={() => {
          // Approving asks first: nothing is sent until the dialog's Approve is pressed.
          if (submitting.current) return;
          mutation.reset();
          setApprovedHere(false);
          setConfirmApprove(true);
        }}
      >
        {approved ? "Approved" : phone || revision === undefined ? "Approve" : `Approve revision ${revision}`}
      </Button>
    </Tooltip>
  );
  const barVisible = showBar && !offer;
  const handOver = useHandOver({
    reviewId,
    agent: agent ?? { agentWaiting: false, pendingSend: true, pickedUpAt: null, releasedAt: null, newestRevision },
    approved,
    lifecycle,
    returnFocus: barVisible ? statusRef : (actionsTrigger ?? sendTrigger),
    barFocus: phone ? undefined : (actionsTrigger ?? statusRef),
  });
  const { showNote, canResume, openResume } = handOver;
  const actions = !readOnly && lifecycle && (
    <ReviewActions
      reviewId={reviewId}
      lifecycle={lifecycle}
      unsentCount={unsentCount}
      phone={phone}
      leadingItems={leadingItems}
      revokeItem={revokeItem}
      onOpenChange={onActionsOpenChange}
      triggerRef={actionsTrigger}
      howToResume={!phone && agent ? { disabled: !canResume || sending, onSelect: openResume } : undefined}
    />
  );
  const status = (
    <div
      ref={statusRef}
      tabIndex={-1}
      className={cn("flex min-w-0 flex-col gap-0.5 outline-none", phone && "flex-1 overflow-hidden")}
    >
      <span
        className={cn(
          "flex items-center gap-1.5 text-13 font-semibold leading-[1.2] text-fg-1",
          !(phone && (unsentAnswers || pickCount)) && "whitespace-nowrap",
        )}
      >
        {unsentCount > 0 && !(phone && unsentAnswers) && (
          <span
            aria-hidden={phone && !unsentAnswers ? undefined : true}
            className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-accent px-[5px] text-[10.5px] font-semibold tabular-nums text-accent-fg"
          >
            {unsentCount}
          </span>
        )}
        {unsentCount > 0 && !(phone && unsentAnswers) && " "}
        {pickCount && !unsentCount
          ? `Follow ${picksOnQuestions(pickCount)}`
          : unsentAnswers > 0
            ? feedbackCount(unsentCount, unsentAnswers, true)
            : phone
              ? unsentCount > 0
                ? "to send"
                : "Nothing to send"
              : unsentCount > 0
                ? `${unsentCount} unsent ${plural(unsentCount, "comment")}`
                : "No unsent comments"}
      </span>
      {phone ? (
        <span className="text-fg-3 [font:var(--type-meta)]">{revision !== undefined && `Revision ${revision}`}</span>
      ) : (
        showNote &&
        agent && (
          <span className="text-fg-3 [font:var(--type-meta)]">
            {agentStatusText(agent)}
            {canResume && (
              <>
                {" · "}
                <button type="button" disabled={sending} className={linkButtonClass} onClick={() => openResume()}>
                  How to resume
                </button>
              </>
            )}
          </span>
        )
      )}
    </div>
  );
  const opensInstructions = !!slot && (!showBar || !!sendReason);
  const showInstructionsTooltip = opensInstructions && !disabled && !retryFeedback;
  // The field carries the key while visible. A comment offer can hide an open bar.
  const sendHint = showInstructionsTooltip && !barVisible && !instructionsDisabled ? hint("review.instructions") : {};
  const sendDescription = [unavailable, sendReason, olderReason].filter(Boolean).join(" ") || undefined;
  const desktopActions = (
    <>
      <div className="flex shrink-0 items-center gap-2">
        {actions}
        {approveButton}
        {unsentCount > 0 && (
          <span hidden={!!slot} id={sendCountId} className="tabular-nums text-fg-3 [font:var(--type-meta)]">
            {unsentCount} to send
          </span>
        )}
        <Tooltip
          content={showInstructionsTooltip ? (sendDescription ?? "Write instructions for the agent") : undefined}
          kbd={sendHint.kbd}
        >
          <Button
            ref={sendTrigger}
            type={slot ? "button" : "submit"}
            onClick={
              slot
                ? () => {
                    if (opensInstructions) focusInstructions();
                    else void submit("go");
                  }
                : undefined
            }
            variant="send"
            icon={Send}
            disabled={disabled || !!retryFeedback || (!slot && !!sendReason)}
            loading={sending}
            aria-describedby={[describedBy, unsentCount > 0 && sendCountId].filter(Boolean).join(" ") || undefined}
            aria-keyshortcuts={sendHint["aria-keyshortcuts"]}
            title={showInstructionsTooltip ? undefined : sendDescription}
          >
            {unsentAnswers || pickCount ? label : "Send"}
          </Button>
        </Tooltip>
      </div>
      <div hidden>
        {approveBlocked && approvalReason}
        {!showBarReason && reason}
        {olderMessage}
        {slot && unavailable && <span id={revisionStatus}>{unavailable}</span>}
      </div>
    </>
  );
  const bar = showBar && (
    <section
      data-bottom-bar
      hidden={!!offer}
      aria-label={phone ? "Send and approve" : "Send feedback"}
      className="shrink-0 border-t border-line-1 bg-surface"
    >
      {readOnly && <p className="px-4 pt-2 text-13 text-fg-3">This is a sample. Nothing is sent.</p>}
      {phone ? (
        <div className="flex min-h-13 flex-nowrap items-center gap-[0.625rem] py-1.5 pr-[0.625rem] pl-[0.875rem]">
          {/* This row fills the phone width exactly, so density changes only its height. */}
          {status}
          <div className="flex shrink-0 flex-nowrap items-center gap-[0.375rem] [&>*]:shrink-0">
            {actions}
            {approveButton}
            <Sheet
              side="bottom"
              title="Send feedback"
              open={sheetOpen}
              onOpenChange={(open) => {
                if (open && !submitting.current) mutation.reset();
                setSheetOpen(open);
              }}
              trigger={
                <Button
                  ref={sendTrigger}
                  variant="send"
                  size="lg"
                  icon={Send}
                  disabled={disabled || !!retryFeedback}
                  loading={sending}
                  aria-describedby={
                    [
                      unavailable && revisionStatus,
                      (retryFeedback || unsavedReason || retiredReason) && sendReasonId,
                      olderReason && olderReasonId,
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                >
                  Send
                </Button>
              }
              footer={
                <div className="flex w-full flex-col gap-2">
                  {(!showBarReason || sheetOpen) && reason}
                  {retry}
                  {olderReason && <p className="m-0 text-fg-3 [font:var(--type-meta)]">{olderMessage}</p>}
                  {unavailable && (
                    <p
                      id={revisionStatus}
                      role={revisionError ? "alert" : "status"}
                      className="m-0 text-fg-3 [font:var(--type-meta)]"
                    >
                      {unavailable}
                    </p>
                  )}
                  {feedback}
                  <Button
                    type="submit"
                    form={formId}
                    variant="send"
                    size="lg"
                    fullWidth
                    className="h-auto min-h-(--touch-min) whitespace-normal"
                    icon={Send}
                    disabled={disabled || !!sendReason}
                    loading={sending}
                    aria-describedby={describedBy}
                  >
                    {label} on revision {revision ?? "…"}
                  </Button>
                </div>
              }
            >
              <form
                ref={formRef}
                id={formId}
                className="space-y-4"
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    event.target instanceof HTMLInputElement &&
                    event.target.type === "radio"
                  )
                    event.preventDefault();
                }}
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit("go");
                }}
              >
                <ModePicker cards value={mode} onChange={changeMode} disabled={sending || readOnly} />
                <Textarea
                  label="Instructions"
                  placeholder="Optional. Applies to every comment in this Send."
                  rows={2}
                  maxLength={LIMITS.instructionChars}
                  disabled={sending}
                  value={instruction}
                  onChange={(event) => changeInstruction(event.target.value)}
                />
                {showNote && agent && (
                  <HandOverNote text={handOver.text} commandFor={canResume ? reviewId : undefined} />
                )}
              </form>
            </Sheet>
          </div>
        </div>
      ) : (
        <form
          ref={formRef}
          className="flex min-h-(--sendbar-h) items-center gap-2.5 py-2 pr-3 pl-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit("go");
          }}
        >
          {status}
          <div className="flex min-w-0 flex-1 justify-end gap-2">
            <div className="relative flex min-w-0 max-w-[520px] flex-1 items-center">
              <Icon icon={Pencil} size={14} className="pointer-events-none absolute left-[9px] text-fg-3" />
              <textarea
                ref={desktopInstructions}
                aria-keyshortcuts={instructionsDisabled ? undefined : hint("review.instructions")["aria-keyshortcuts"]}
                aria-label="Instructions"
                rows={1}
                enterKeyHint="enter"
                placeholder="Instructions for the agent (optional)"
                className={cn(
                  inputClass,
                  inputSizes.sm,
                  "h-[1.75rem] min-h-[1.75rem] max-h-32 resize-none overflow-y-auto py-[3px] pl-[30px] leading-[1.25rem]",
                  instruction && "h-auto [field-sizing:content]",
                )}
                maxLength={LIMITS.instructionChars}
                disabled={instructionsDisabled}
                value={instruction}
                onFocus={() => setOpened(true)}
                onChange={(event) => changeInstruction(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && canClose && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    event.stopPropagation();
                    closeBar();
                    return;
                  }
                  if (
                    event.key !== "Enter" ||
                    !(event.metaKey || event.ctrlKey) ||
                    event.nativeEvent.isComposing ||
                    event.keyCode === 229
                  )
                    return;
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }}
              />
              <kbd className="ml-1.5 shrink-0 text-fg-3 [font:var(--type-meta)]">{shortcut}</kbd>
            </div>
            <ModePicker value={mode} onChange={changeMode} disabled={sending || readOnly} />
          </div>
          {!slot && desktopActions}
          {canClose && <IconButton label="Close" icon={X} onClick={closeBar} />}
        </form>
      )}
      {(!phone || !sheetOpen) &&
        ((!slot && unavailable) ||
          showBarReason ||
          (phone && (approveBlocked || olderReason)) ||
          (mutation.error && !confirmApprove)) && (
          <div className="space-y-1 px-4 pb-2">
            {!slot && unavailable && (
              <p
                id={revisionStatus}
                role={revisionError ? "alert" : "status"}
                className="m-0 text-fg-3 [font:var(--type-meta)]"
              >
                {unavailable}
              </p>
            )}
            {phone && approveBlocked && <p className="m-0 text-fg-3 [font:var(--type-meta)]">{approvalReason}</p>}
            {showBarReason && (
              <p className="m-0 flex flex-wrap items-center gap-x-2 text-fg-3 [font:var(--type-meta)]">
                {reason}
                {retry}
                {!retryFeedback && unsavedReason && !retiredReason && onShowDrafts && (
                  <button
                    type="button"
                    className={cn(
                      linkButtonClass,
                      "[@media(any-pointer:coarse)]:min-h-(--touch-min) [@media(any-pointer:coarse)]:px-2",
                    )}
                    aria-describedby={sendReasonId}
                    onClick={onShowDrafts}
                  >
                    Show
                  </button>
                )}
              </p>
            )}
            {phone && olderReason && <p className="m-0 text-fg-3 [font:var(--type-meta)]">{olderMessage}</p>}
            {!confirmApprove && feedback}
          </div>
        )}
    </section>
  );
  return (
    <>
      {slot && createPortal(desktopActions, slot)}
      {handOver.notice}
      {bar}
      <Dialog
        open={confirmApprove}
        returnFocus={approvedHere ? (showBar ? statusRef : sendTrigger) : approveTrigger}
        preferReturnFocus={approvedHere}
        onOpenChange={(open) => {
          if (!open && !sending) setConfirmApprove(false);
        }}
        title={revision === undefined ? "Approve this revision?" : `Approve revision ${revision}?`}
        description={
          <>
            The agent receives the approval, now if one is waiting and otherwise when it next picks up. The review{" "}
            {lifecycle?.groupId ? "stays in its group" : "moves to Done"}.
            {open > 0 && (
              <span className="mt-2 block">
                {open} of {total} Needs you {plural(total, "row")} {open === 1 ? "is" : "are"} still open.
              </span>
            )}
            {openRecommendation && (
              <span className="mt-2 block">
                For an open row with a recommended option, the agent goes with that option.
              </span>
            )}
            {openQuestions > 0 && (
              <span className="mt-2 block">
                {openQuestions} {plural(openQuestions, "question is", "questions are")} unanswered.
              </span>
            )}
            {acceptedRows > 0 && (
              <span className="mt-2 block">
                Your {plural(acceptedRows, "answer")} to {acceptedRows} {plural(acceptedRows, "row")}{" "}
                {acceptedRows === 1 ? "goes" : "go"} out with the approval.
              </span>
            )}
          </>
        }
        actions={
          <>
            <Button data-autofocus disabled={sending} onClick={() => setConfirmApprove(false)}>
              Cancel
            </Button>
            <Button variant="approve" loading={sending} onClick={() => void submit("approve")}>
              Approve
            </Button>
          </>
        }
      >
        {feedback && <div className="mt-2">{feedback}</div>}
      </Dialog>
    </>
  );
}
