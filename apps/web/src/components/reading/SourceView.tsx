import type { RevisionView, SourceDocChanges, SourceLinesTarget, ThreadView } from "@recense/contract";
import { Fragment, memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { changeRequest } from "../../lib/comments.ts";
import { claimDraft } from "../../lib/composer-owner.ts";
import { draftKey } from "../../lib/drafts.ts";
import { useChangeLevel } from "../../lib/layout-store.ts";
import { linesErrorMessage } from "../../lib/line-context.ts";
import { useReadOnlyReview } from "../../lib/read-only-review.ts";
import { focusReadingTarget } from "../../lib/reading-focus.ts";
import { focusThreadCard } from "../../lib/use-thread-resolution.ts";
import type { ReaderProps } from "./BlockReader.tsx";
import { SourceLines } from "./SourceLines.tsx";
import { SourceMark } from "./SourceMark.tsx";
import { sourceLinesTarget } from "./sourceLinesTarget.ts";

type SourceDoc = Extract<RevisionView["docs"][number], { kind: "source" }>;
const chunkStart = (line: number) => Math.floor((line - 1) / 200) * 200 + 1;

function sourceGroups(lines: SourceDoc["lines"], changes?: SourceDocChanges) {
  type Mark = SourceDocChanges[number];
  const byLine = new Map<number, Mark>();
  type Chunk = { start: number; lines: SourceDoc["lines"]; labels: number };
  const groups: { start: number; mark?: Mark; chunks: Chunk[] }[] = [];
  function group(start: number, end: number, mark?: Mark) {
    if (start > end) return;
    const chunks = [];
    for (let first = start; first <= end; first = chunkStart(first) + 200) {
      const last = Math.min(end, chunkStart(first) + 199);
      // Full and Quiet both reserve one placeholder row above each mark start.
      let labels = 0;
      if (!mark && byLine.size) for (let n = first; n <= last; n++) if (byLine.get(n)?.start === n) labels++;
      chunks.push({ start: first, lines: lines.slice(first - 1, last), labels });
    }
    groups.push({ start, mark, chunks });
  }
  let start = 1;
  for (const mark of changes ?? []) {
    for (let n = mark.start; n <= mark.end; n++) byLine.set(n, mark);
    // A mark crossing a chunk boundary owns a single label even when its first rows unmount.
    // Shorter marks live inside the virtualized chunk with their rows.
    if (chunkStart(mark.start) === chunkStart(mark.end)) continue;
    group(start, mark.start - 1);
    group(mark.start, mark.end, mark);
    start = mark.end + 1;
  }
  group(start, lines.length);
  return { groups, byLine };
}

export const SourceView = memo(function SourceView({
  doc,
  reviewId,
  revision,
  threads,
  changedBlocks,
  topics,
  activeThreadId,
  threadJump,
}: ReaderProps & { doc: SourceDoc }) {
  const readOnly = useReadOnlyReview();
  const level = useChangeLevel();
  const root = useRef<HTMLDivElement>(null);
  const anchor = useRef<number | undefined>(undefined);
  const opener = useRef<HTMLButtonElement | null>(null);
  const [target, setTarget] = useState<SourceLinesTarget | null>(null);
  const [error, setError] = useState("");
  const [focus, setFocus] = useState<{ id: string; end: number }>();
  const showThread = useCallback((thread: ThreadView) => {
    if (thread.placement.status === "placed" && thread.placement.location.kind === "source-lines")
      setFocus({ id: thread.id, end: thread.placement.location.end });
  }, []);
  // The target may be in a placeholder chunk. Focus only after its rows mount.
  useLayoutEffect(() => {
    if (!focus || !root.current) return;
    const card = root.current.querySelector<HTMLElement>(`[id="thread-${CSS.escape(focus.id)}"]`);
    if (card) focusThreadCard(card);
  }, [focus]);
  const texts = useMemo(() => doc.lines.map((line) => line.map((token) => token.text).join("")), [doc.lines]);
  const { groups, byLine } = useMemo(() => sourceGroups(doc.lines, doc.changes), [doc.lines, doc.changes]);
  const { byEnd, marked, active, requiredChunks, requests, ordered } = useMemo(() => {
    const byEnd = new Map<number, RevisionView["threads"]>();
    const byMark = new Map<SourceDocChanges[number], RevisionView["threads"]>();
    const marked = new Set<number>();
    const active = new Set<number>();
    const requiredChunks = new Set<number>();
    for (const thread of threads) {
      if (thread.placement.status !== "placed") continue;
      const location = thread.placement.location;
      if (location.kind !== "source-lines" || location.path !== doc.path || location.end > texts.length) continue;
      const group = byEnd.get(location.end) ?? [];
      group.push(thread);
      byEnd.set(location.end, group);
      for (let line = location.start; line <= location.end; line++) {
        marked.add(line);
        const mark = byLine.get(line);
        if (mark && (line === location.start || line === mark.start)) {
          const candidates = byMark.get(mark) ?? [];
          candidates.push(thread);
          byMark.set(mark, candidates);
        }
        if (thread.id === activeThreadId || thread.id === threadJump?.threadId) requiredChunks.add(chunkStart(line));
        if (thread.id === activeThreadId) active.add(line);
      }
    }
    const start = (thread: ThreadView) =>
      thread.placement.status === "placed" && thread.placement.location.kind === "source-lines"
        ? thread.placement.location.start
        : 0;
    const requests = new Map<number, NonNullable<ReturnType<typeof changeRequest>>>();
    for (const [mark, candidates] of byMark) {
      const request = changeRequest(
        candidates.sort((a, b) => start(a) - start(b)),
        mark.revision,
        showThread,
      );
      if (request) requests.set(mark.start, request);
    }
    const ordered = [...byEnd.keys()].sort((a, b) => a - b).flatMap((end) => byEnd.get(end) ?? []);
    return { byEnd, marked, active, requiredChunks, requests, ordered };
  }, [threads, doc.path, texts.length, activeThreadId, threadJump?.threadId, byLine, showThread]);
  const advance = useCallback(
    (id: string, openIds: ReadonlySet<string>) => {
      const index = ordered.findIndex((thread) => thread.id === id);
      if (index < 0) return;
      const next = ordered.find((thread, i) => i > index && openIds.has(thread.id));
      if (next) showThread(next);
      else focusReadingTarget(root.current);
    },
    [ordered, showThread],
  );
  const select = useCallback(
    (line: number, extend: boolean, button: HTMLButtonElement) => {
      if (readOnly) return;
      if (!extend || anchor.current === undefined) anchor.current = line;
      opener.current = button;
      const next = sourceLinesTarget(doc.path, texts, Math.min(anchor.current, line), Math.max(anchor.current, line));
      if ("error" in next) {
        setTarget(null);
        setError(linesErrorMessage(next.error));
        return;
      }
      claimDraft(draftKey(reviewId, next), "reading");
      setTarget(next);
      setError("");
    },
    [readOnly, doc.path, texts, reviewId],
  );
  const close = useCallback(() => {
    setTarget(null);
    anchor.current = undefined;
  }, []);
  const returnFocus = useCallback(() => (opener.current?.isConnected ? opener.current : root.current), []);
  return (
    <div ref={root} className="em-source" tabIndex={-1}>
      {error && (
        <p role="alert" className="p-3">
          {error}
        </p>
      )}
      {!doc.lines.length && (
        <p className="p-3">{doc.unrendered ? "This file could not be shown." : "This file is empty."}</p>
      )}
      <div
        className="em-source-scroll"
        onClickCapture={(event) => {
          const button =
            event.target instanceof Element
              ? event.target.closest<HTMLButtonElement>("button[data-source-number]")
              : null;
          if (button) select(Number(button.dataset.sourceNumber), event.shiftKey, button);
        }}
      >
        <div className="em-source-sheet">
          {groups.map((group) => {
            const chunks = group.chunks.map(({ start, lines, labels }) => {
              const end = start + lines.length - 1;
              const selected = target && target.start <= end && target.end >= start;
              return (
                <SourceLines
                  key={start}
                  lines={lines}
                  start={start}
                  required={
                    !!selected ||
                    requiredChunks.has(chunkStart(start)) ||
                    (!!focus && focus.end >= start && focus.end <= end)
                  }
                  requests={requests}
                  advance={advance}
                  changes={byLine}
                  level={group.mark || labels ? level : "off"}
                  labels={level === "off" ? 0 : labels}
                  grouped={!!group.mark}
                  selectionStart={selected ? Math.max(start, target.start) : undefined}
                  selectionEnd={selected ? Math.min(end, target.end) : undefined}
                  target={target && target.end >= start && target.end <= end ? target : null}
                  byEnd={byEnd}
                  marked={marked}
                  active={active}
                  onClose={close}
                  returnFocus={returnFocus}
                  reviewId={reviewId}
                  revision={revision}
                  changedBlocks={changedBlocks}
                  topics={topics}
                  threadJump={threadJump}
                />
              );
            });
            return group.mark ? (
              <SourceMark
                key={group.start}
                revision={group.mark.revision}
                level={level}
                request={requests.get(group.start)}
              >
                {chunks}
              </SourceMark>
            ) : (
              <Fragment key={group.start}>{chunks}</Fragment>
            );
          })}
        </div>
      </div>
    </div>
  );
});
