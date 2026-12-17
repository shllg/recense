import type { InboxItem, KeyBinding } from "@recense/contract";
import { Link } from "@tanstack/react-router";
import {
  CircleAlert,
  CircleCheck,
  Ellipsis,
  GripVertical,
  MessageCircleQuestion,
  MessageSquare,
  Pencil,
  Pin,
  Tag,
} from "lucide-react";
import { useRef } from "react";
import { plural } from "../../lib/count.ts";
import { decisionCountText } from "../../lib/needs-you.ts";
import { jumpBadge, shortcutHint } from "../../lib/shortcuts.ts";
import { relativeTime } from "../../lib/time.ts";
import { useRowSwipe } from "../../lib/use-row-swipe.ts";
import { agentDotClasses, agentStatusOf, agentStatusText } from "../status/AgentStatus.tsx";
import { OriginBadge } from "../status/OriginBadge.tsx";
import { SnoozeBadge, StateBadge } from "../status/StateBadge.tsx";
import { TagLinks } from "../TagLinks.tsx";
import { Icon } from "../ui/Icon.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { cn } from "../ui/utils.ts";
import { usePinList } from "./PinOrder.tsx";
import { useRowMenu, useRowMenuTrigger } from "./RowMenu.tsx";

/** Approved and Done reviews need no work: dim them until the reviewer points at or focuses one. */
export const doneDimmed = "opacity-60 hover:opacity-100 focus-within:opacity-100 aria-[current=page]:opacity-100";

export function looksDone(review: InboxItem) {
  return review.list === "done" || review.state === "approved";
}

export function needsAttention(review: InboxItem) {
  return (
    review.state === "open" && !review.snoozed && !review.movedTo && (review.agentWaiting || review.unsentCount > 0)
  );
}

export function ReviewRow({
  review,
  now,
  onOpen,
  itemsOrigin,
  highlight = false,
  pinned = false,
  jumpBinding,
  tagLimit,
}: {
  review: InboxItem;
  now: number;
  itemsOrigin?: string;
  onOpen?: () => void;
  highlight?: boolean;
  pinned?: boolean;
  jumpBinding: KeyBinding;
  tagLimit: 1 | 3;
}) {
  const jump = jumpBadge(jumpBinding);
  const hint = shortcutHint(jumpBinding);
  const openMenu = useRowMenu();
  const pinOrder = usePinList();
  const pinDragging = pinOrder?.state.draggingId === review.id;
  const menuTrigger = useRowMenuTrigger(review, { inPinnedList: !!pinOrder });
  const swipe = useRowSwipe<HTMLDivElement>(!!openMenu && !review.movedTo);
  const link = useRef<HTMLAnchorElement>(null);
  const linkedTags = review.tags.length > 0 && !review.movedTo;
  const attention = needsAttention(review);
  const agent = agentStatusOf(review);
  // Branch and tags share the bottom grid cell with the full-row link. Only its controls take pointer events.
  const branchAndTags = (
    <span
      className={cn(
        "col-start-1 row-start-3 flex min-w-0 items-center text-12 leading-[1.3] text-fg-3",
        linkedTags && "pointer-events-none relative pb-2.25 pl-2.5",
        linkedTags &&
          looksDone(review) &&
          "opacity-60 group-hover/row:opacity-100 group-focus-within/row:opacity-100 peer-aria-[current=page]:opacity-100",
      )}
    >
      {(review.branch || review.movedTo) && (
        <span
          aria-hidden={linkedTags || undefined}
          className={cn(
            "truncate font-mono",
            review.tags.length > 0 && "min-w-[6ch] shrink-[4] after:inline-block after:w-1",
          )}
        >
          {review.movedTo ? `Moved to ${new URL(review.movedTo).host}` : review.branch}
        </span>
      )}
      {review.tags.length > 0 && (
        <span className="inline-flex min-w-0 items-center gap-1">
          <Icon icon={Tag} size={14} />
          {linkedTags ? (
            <TagLinks tags={review.tags} limit={tagLimit} />
          ) : (
            <span
              role="img"
              aria-label={`Tags: ${review.tags.map((tag) => tag.name).join(", ")}`}
              className="inline-flex min-w-0 gap-1"
            >
              <span className="truncate">
                {review.tags
                  .slice(0, tagLimit)
                  .map((tag) => tag.name)
                  .join(" · ")}
              </span>
              {review.tags.length > tagLimit && <span className="shrink-0"> +{review.tags.length - tagLimit}</span>}
            </span>
          )}
        </span>
      )}
    </span>
  );
  const contents = (
    <>
      <span className="col-start-1 row-start-1 flex min-w-0 items-center gap-1.5 text-11 leading-[1.2] text-fg-3">
        {jump && !review.movedTo && (
          <span
            aria-hidden="true"
            data-jump-number
            className="inline-grid h-[14px] min-w-[14px] shrink-0 place-items-center rounded-[3px] border border-line-2 px-[3px] font-mono text-[10px] font-medium leading-none text-fg-3 tabular-nums"
          >
            {jump}
          </span>
        )}
        <span aria-hidden="true" className="inline-flex [&>span]:size-[7px] [&>span]:opacity-85">
          <OriginBadge origin={review.origin} dot />
        </span>
        <span className="min-w-0 truncate">{review.origin.name}</span>
        {review.project !== null && (
          <>
            <span aria-hidden="true" className="shrink-0 text-fg-3">
              ·
            </span>
            <span dir="auto" className="min-w-0 truncate">
              {review.project}
            </span>
          </>
        )}
      </span>
      <span className="col-start-2 row-start-1 inline-flex items-center justify-end whitespace-nowrap text-12 font-normal text-fg-3 tabular-nums">
        {pinned && (
          <span role="img" aria-label="Pinned" className="mr-1.5 inline-flex text-fg-3">
            <Icon icon={Pin} size={11} />
          </span>
        )}
        {review.snoozed ? (
          <SnoozeBadge until={review.snoozedUntil} now={now} variant="compact" />
        ) : review.state === "open" ? (
          <time dateTime={review.updatedAt} title={new Date(review.updatedAt).toLocaleString()}>
            {relativeTime(review.updatedAt, now)}
          </time>
        ) : (
          <StateBadge state={review.state} variant="inline" />
        )}
      </span>
      <span
        className={cn(
          "relative col-span-2 row-start-2 min-w-0 text-13 leading-[1.35] font-[450] group-aria-[current=page]:font-medium group-aria-[current=page]:text-fg-1",
          attention && "font-medium text-fg-1",
        )}
      >
        {attention && (
          <span
            aria-hidden="true"
            className="absolute top-1/2 -left-2.5 size-[5px] -translate-y-1/2 rounded-full bg-needs-you"
          />
        )}
        <span className="block truncate">
          {attention && <span className="sr-only">Needs you. </span>}
          {review.title}
        </span>
      </span>
      {linkedTags ? review.branch && <span className="sr-only">{review.branch}</span> : branchAndTags}
      {!review.movedTo && (
        <span className="col-start-2 row-start-3 flex min-w-0 items-center justify-end gap-2 text-11 font-medium leading-none text-fg-3 tabular-nums">
          {review.needsYouCount !== null && (
            <span data-needs-you-count className="inline-flex min-w-0 items-center gap-[3px]">
              <Icon icon={review.needsYouCount > 0 ? CircleAlert : CircleCheck} size={11} />
              <span className="min-w-0 truncate">{decisionCountText(review.needsYouCount)}</span>
            </span>
          )}
          {review.openQuestions != null && (
            <span className="inline-flex min-w-0 items-center gap-[3px]">
              <Icon icon={MessageCircleQuestion} size={11} />
              <span className="min-w-0 truncate">
                {review.openQuestions}
                {plural(review.openQuestions, " open question")}
              </span>
            </span>
          )}
          {review.openThreads > 0 && (
            <span className="inline-flex items-center gap-[3px]">
              <Icon icon={MessageSquare} size={11} />
              {review.openThreads}
              <span className="sr-only">{plural(review.openThreads, " open thread")}</span>
            </span>
          )}
          {review.unsentCount > 0 && (
            <span className="inline-flex items-center gap-[3px] text-accent-text">
              <Icon icon={Pencil} size={11} />
              {review.unsentCount}
              <span className="sr-only"> unsent</span>
            </span>
          )}
          {agent && agent !== "approved" && (
            <span
              role="img"
              aria-label={agentStatusText(agent, review.pickedUpAt, now)}
              className={cn("size-[7px] shrink-0 rounded-full", agentDotClasses[agent])}
            />
          )}
        </span>
      )}
    </>
  );
  const className = cn(
    "group relative grid w-full rounded-sm px-2.5 pt-2 pb-2.25 text-left text-fg-2 no-underline",
    highlight && "em-inbox-new",
  );
  return (
    <li
      ref={swipe.row}
      data-pin-row={pinOrder ? review.id : undefined}
      data-pin-dragging={pinDragging || undefined}
      className={cn(
        "relative",
        (swipe.dragging || swipe.offset !== 0) && "overflow-hidden",
        pinDragging && "opacity-50",
      )}
    >
      {review.movedTo ? (
        <div
          className={cn(
            className,
            "grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_auto_auto] gap-x-2 gap-y-0.75 opacity-50",
          )}
          aria-disabled="true"
        >
          {contents}
        </div>
      ) : (
        <div
          ref={swipe.content}
          {...swipe.handlers}
          onClickCapture={swipe.guardClick}
          className={cn(
            "group/row grid grid-cols-[minmax(0,1fr)_fit-content(80%)] grid-rows-[auto_auto_auto] gap-x-2 gap-y-0.75 touch-pan-y touch-pinch-zoom motion-reduce:transition-none",
            !swipe.dragging && "transition-transform duration-(--dur-2) ease-(--ease-out)",
          )}
        >
          <Link
            ref={link}
            draggable={pinOrder ? false : undefined}
            {...menuTrigger}
            data-inbox-row={review.id}
            data-row-menu={review.id}
            aria-keyshortcuts={hint["aria-keyshortcuts"]}
            to="/r/$reviewId"
            params={{ reviewId: review.id }}
            search={{ rev: review.newestRevision }}
            state={itemsOrigin ? (state) => ({ itemsOrigin, itemsOriginKey: state.__TSR_key ?? state.key }) : undefined}
            activeOptions={{ includeSearch: false }}
            activeProps={{ "aria-current": "page" }}
            onClick={(event) => {
              if (
                !event.defaultPrevented &&
                event.button === 0 &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.shiftKey &&
                !event.altKey
              )
                onOpen?.();
            }}
            className={cn(
              className,
              "peer col-start-1 col-span-full row-start-1 row-span-3 grid-cols-subgrid grid-rows-subgrid group-hover/row:bg-hover hover:text-fg-2 aria-[current=page]:bg-active",
              looksDone(review) && [doneDimmed, "group-hover/row:opacity-100 group-focus-within/row:opacity-100"],
            )}
          >
            {contents}
          </Link>
          {linkedTags && branchAndTags}
        </div>
      )}
      {pinOrder?.meta.draggable && !review.movedTo && (
        <span aria-hidden="true" className="em-pin-grip pointer-events-none absolute top-2 left-0 text-fg-3">
          <Icon icon={GripVertical} size={8} />
        </span>
      )}
      {(swipe.dragging || swipe.offset < 0) && openMenu && !review.movedTo && (
        <div
          ref={swipe.actions}
          className={cn(
            "absolute inset-y-0 right-0 flex items-center justify-end overflow-hidden motion-reduce:transition-none",
            !swipe.dragging && "transition-[width] duration-(--dur-2) ease-(--ease-out)",
          )}
        >
          <IconButton
            icon={Ellipsis}
            label={`Actions for “${review.title}”`}
            tooltip={false}
            size="lg"
            className="size-11"
            onClick={(event) => {
              if (!link.current) return;
              openMenu({
                reviewId: review.id,
                inPinnedList: !!pinOrder,
                via: "pointer",
                anchor: event.currentTarget.getBoundingClientRect(),
                align: "end",
                row: link.current,
                onClose: swipe.hide,
              });
            }}
          />
        </div>
      )}
    </li>
  );
}
