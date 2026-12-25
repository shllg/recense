import { type RefObject, useEffect, useState } from "react";
import { isUnsentComment } from "../../lib/comments.ts";
import { useDraftClaim } from "../../lib/composer-owner.ts";
import { draftKey, editDraftKey } from "../../lib/drafts.ts";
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
        return (
          <button
            key={first.thread.id}
            type="button"
            data-thread-chip
            className="em-thread-chip"
            style={{ top: chip.top }}
            ref={(element) => {
              if (!element) return;
              for (const entry of chip.entries) chipsRef.current.set(entry.thread.id, element);
              return () => {
                for (const entry of chip.entries) chipsRef.current.delete(entry.thread.id);
                // A refresh can remove the last chip just after the dialog returned focus to it.
                if (document.activeElement === element)
                  queueMicrotask(() => {
                    if (!element.isConnected && document.activeElement === document.body)
                      root.current?.focus({ preventScroll: true });
                  });
              };
            }}
            aria-label={`${chip.entries.length} ${chip.entries.length === 1 ? "comment" : "comments"}`}
            aria-haspopup="dialog"
            aria-expanded={chip.entries.some((entry) => entry.thread.id === openEntry?.thread.id)}
            onClick={() => state.open(first)}
          >
            {chip.entries.length}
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
