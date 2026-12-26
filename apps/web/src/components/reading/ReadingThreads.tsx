import { type RefObject, useEffect, useState } from "react";
import { isUnsentComment } from "../../lib/comments.ts";
import { useDraftClaim } from "../../lib/composer-owner.ts";
import { opinionLabel, threadCounts } from "../../lib/contributors.ts";
import { plural } from "../../lib/count.ts";
import { draftKey, editDraftKey } from "../../lib/drafts.ts";
import { ContributorCount } from "../status/ContributorCount.tsx";
import type { ReaderProps } from "./BlockReader.tsx";
import { passageRect, type ReaderThread, visibleReadingArea } from "./reader-thread-ranges.ts";
import { ThreadPopover } from "./ThreadPopover.tsx";
import type { useReaderThreads } from "./use-reader-threads.ts";

type State = ReturnType<typeof useReaderThreads>;
export function ReadingThreads({
  state,
  root,
  ...props
}: Pick<ReaderProps, "reviewId" | "revision" | "changedBlocks" | "topics"> & {
  state: State;
  root: RefObject<HTMLDivElement | null>;
}) {
  const { openEntry, chips, chipsRef } = state;
  return (
    <>
      {state.entries.map((entry) => (
        <ThreadDraftIntent
          key={entry.thread.id}
          entry={entry}
          reviewId={props.reviewId}
          active={entry.thread.id === openEntry?.thread.id}
          open={state.open}
        />
      ))}
      {chips.map((chip) => {
        const first = chip.entries[0];
        if (!first) return null;
        const { all, opinions } = threadCounts(chip.entries.map(({ thread }) => thread));
        const label = [all && `${all} ${plural(all, "comment")}`, opinions && opinionLabel(opinions)]
          .filter(Boolean)
          .join(", ");
        return (
          <button
            key={first.thread.id}
            type="button"
            data-thread-chip={chip.entries.map(({ thread }) => `thread-${thread.id}`).join(" ")}
            className="em-thread-chip"
            style={{ top: chip.top }}
            ref={(element) => {
              for (const entry of chip.entries) {
                if (element) chipsRef.current.set(entry.thread.id, element);
                else chipsRef.current.delete(entry.thread.id);
              }
            }}
            aria-label={label}
            aria-haspopup="dialog"
            aria-expanded={chip.entries.some((entry) => entry.thread.id === openEntry?.thread.id)}
            onClick={() => state.open(first)}
          >
            {all || null}
            <ContributorCount opinions={opinions} />
          </button>
        );
      })}
      {openEntry && (
        <ThreadPopover
          {...props}
          thread={openEntry.thread}
          root={root}
          popover={state.popover}
          index={state.index}
          total={state.total}
          step={state.step}
          close={state.close}
          returnFocus={state.returnFocus}
          layout={chips}
          anchor={() => {
            const container = root.current;
            if (!container) return;
            const area = visibleReadingArea(container);
            return { rect: passageRect(openEntry, area) ?? openEntry.element.getBoundingClientRect(), area, container };
          }}
        />
      )}
    </>
  );
}

/** Honor an explicit Resume without opening threads merely because they have saved drafts. */
function ThreadDraftIntent({
  entry,
  reviewId,
  active,
  open,
}: {
  entry: ReaderThread;
  reviewId: string;
  active: boolean;
  open: State["open"];
}) {
  const reply = draftKey(reviewId, entry.thread.target, entry.thread.id);
  const edits = entry.thread.comments.filter(isUnsentComment).map((comment) => editDraftKey(reviewId, comment.id));
  const claim = useDraftClaim([reply, ...edits], "reading");
  const [handled, setHandled] = useState<typeof claim>();
  useEffect(() => {
    if (!active && claim && claim !== handled) open(entry, true);
    if (claim !== handled) setHandled(claim);
  }, [claim, handled, entry, active, open]);
  return null;
}
