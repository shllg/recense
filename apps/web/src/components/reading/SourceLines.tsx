import type {
  ChangeLevel,
  RevisionView,
  SourceDocChanges,
  SourceLinesTarget,
  SourceToken,
  SyntaxRole,
} from "@recense/contract";
import {
  type CSSProperties,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ComposerVisibilityContext } from "../../lib/composer-owner.ts";
import { useReadOnlyReview } from "../../lib/read-only-review.ts";
import type { ChangeRequest } from "../status/ChangedMarker.tsx";
import { AnchoredComposer } from "../threads/Composer.tsx";
import { ThreadCard } from "../threads/ThreadCard.tsx";
import type { ReaderProps } from "./BlockReader.tsx";
import { BlockThreads } from "./BlockThreads.tsx";
import { SourceMark } from "./SourceMark.tsx";
import { ThreadComposerContext } from "./ThreadComposerContext.ts";

const syntaxColors = {
  plain: "var(--syn-plain)",
  keyword: "var(--syn-keyword)",
  type: "var(--syn-type)",
  function: "var(--syn-function)",
  string: "var(--syn-string)",
  number: "var(--syn-number)",
  comment: "var(--syn-comment)",
  punct: "var(--syn-punct)",
  inserted: "var(--diff-add-fg)",
  deleted: "var(--diff-del-fg)",
} as const satisfies Record<SyntaxRole, string>;

// Plain rows have no subscriptions or thread components. Stable tokens and the select callback
// let memo skip every row whose selection/highlight did not change, even for very large docs.
const SourceLine = memo(function SourceLine({
  tokens,
  number,
  selected,
  commented,
  active,
  change,
}: {
  tokens: SourceToken[];
  number: number;
  selected: boolean;
  commented: boolean;
  active: boolean;
  change?: ChangeLevel;
}) {
  const readOnly = useReadOnlyReview();
  return (
    <div
      className="em-source-line"
      data-source-line={number}
      data-change={change}
      data-selected={selected ? "" : undefined}
      data-commented={commented ? "" : undefined}
      data-active={active ? "" : undefined}
    >
      {readOnly ? (
        <span className="em-source-number">{number}</span>
      ) : (
        <button
          type="button"
          className="em-source-number"
          aria-label={`Comment on line ${number}`}
          aria-pressed={selected}
          data-source-number={number}
        >
          {number}
        </button>
      )}
      <code className="em-source-code">
        {tokens.map((token, index) => (
          // Tokens have no identity beyond their place within this immutable server row.
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: A source row is replaced as a whole on revision changes.
            key={index}
            style={
              token.syntax
                ? { color: syntaxColors[token.syntax] }
                : token.light || token.dark
                  ? ({ "--shiki-light": token.light, "--shiki-dark": token.dark } as CSSProperties)
                  : undefined
            }
          >
            {token.text}
          </span>
        ))}
      </code>
    </div>
  );
});

// Unchanged chunks skip reconciliation too: a selection must not walk every row of a large file.
export const SourceLines = memo(function SourceLines({
  lines,
  start,
  selectionStart,
  selectionEnd,
  required,
  target,
  byEnd,
  requests,
  advance,
  marked,
  changes,
  level,
  labels,
  grouped,
  active,
  onClose,
  returnFocus,
  reviewId,
  revision,
  changedBlocks,
  topics,
}: Omit<ReaderProps, "threads"> & {
  lines: SourceToken[][];
  start: number;
  required: boolean;
  selectionStart?: number;
  selectionEnd?: number;
  target: SourceLinesTarget | null;
  byEnd: Map<number, RevisionView["threads"]>;
  requests: ReadonlyMap<number, ChangeRequest>;
  advance: (id: string, openIds: ReadonlySet<string>) => void;
  marked: Set<number>;
  changes: ReadonlyMap<number, SourceDocChanges[number]>;
  level: ChangeLevel;
  labels: number;
  grouped: boolean;
  active: Set<number>;
  onClose: () => void;
  returnFocus: () => HTMLElement | null;
}) {
  const readOnly = useReadOnlyReview();
  const root = useRef<HTMLDivElement>(null);
  const height = useRef<{ pixels: number; labels: number } | undefined>(undefined);
  const [near, setNear] = useState(start <= 400);
  const [manual, setManual] = useState(false);
  const [composers, setComposers] = useState(0);
  const [composerVisibility] = useState(() => new Map<string, boolean>());
  const registerComposer = useCallback(() => {
    setComposers((count) => count + 1);
    return () => setComposers((count) => count - 1);
  }, []);
  const needed = near || required || manual || composers > 0;
  const [mounted, setMounted] = useState(start <= 400);
  const hasThreads = lines.some((_, index) => byEnd.has(start + index));
  useLayoutEffect(() => {
    if (mounted === needed) return;
    // Keep the rows for this commit so the measurement includes discussion cards.
    // The next commit replaces them before paint, retaining their last actual height.
    if (!needed && hasThreads && root.current?.getClientRects().length) {
      const rect = root.current.getBoundingClientRect();
      if (Number.isFinite(rect.height) && rect.height > 0 && Number.isFinite(rect.width) && rect.width > 0)
        height.current = { pixels: rect.height, labels };
    }
    setMounted(needed);
  }, [mounted, needed, hasThreads, labels]);
  useEffect(() => {
    if (!root.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) if (entry.target === root.current) setNear(entry.isIntersecting);
      },
      { rootMargin: "1200px 0px" },
    );
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  if (!mounted && !needed)
    return (
      <div
        ref={root}
        data-source-chunk={start}
        style={{
          height:
            hasThreads && height.current !== undefined
              ? height.current.labels === labels
                ? height.current.pixels
                : `calc(${height.current.pixels}px + ${labels - height.current.labels} * var(--source-line-height))`
              : `calc(${lines.length + labels} * var(--source-line-height))`,
        }}
      >
        {typeof IntersectionObserver === "undefined" && (
          <button type="button" className="em-source-show" onClick={() => setManual(true)}>
            Show lines {start}–{start + lines.length - 1}
          </button>
        )}
      </div>
    );
  const rows: ReactNode[] = [];
  let markedRows: ReactNode[] = [];
  for (const [index, tokens] of lines.entries()) {
    const number = start + index;
    const mark = changes.get(number);
    const group = mark && !grouped ? markedRows : rows;
    const placed = byEnd.get(number);
    const composing = !readOnly && target?.end === number;
    group.push(
      <SourceLine
        key={number}
        tokens={tokens}
        number={number}
        selected={
          selectionStart !== undefined && number >= selectionStart && number <= (selectionEnd ?? selectionStart)
        }
        commented={marked.has(number)}
        active={active.has(number)}
        change={mark && level !== "off" ? level : undefined}
      />,
    );
    if (placed || composing)
      group.push(
        <div key={`discussion-${number}`} className="em-source-discussion" data-source-end={number}>
          {placed && (
            <BlockThreads>
              <ThreadComposerContext value={registerComposer}>
                <ComposerVisibilityContext value={composerVisibility}>
                  {placed.map((thread) => (
                    <ThreadCard
                      key={thread.id}
                      reviewId={reviewId}
                      revision={revision}
                      thread={thread}
                      onResolved={(_, openIds) => advance(thread.id, openIds)}
                      changedBlocks={changedBlocks}
                      topics={topics}
                    />
                  ))}
                </ComposerVisibilityContext>
              </ThreadComposerContext>
            </BlockThreads>
          )}
          {composing && target && (
            <AnchoredComposer
              surface="reading"
              reviewId={reviewId}
              revision={revision}
              target={target}
              topics={topics}
              onSaved={onClose}
              onCancel={onClose}
              returnFocus={returnFocus}
            />
          )}
        </div>,
      );
    if (!grouped && mark?.end === number) {
      rows.push(
        <SourceMark
          key={`mark-${mark.start}`}
          revision={mark.revision}
          level={level}
          request={requests.get(mark.start)}
        >
          {markedRows}
        </SourceMark>,
      );
      markedRows = [];
    }
  }
  return (
    <div ref={root} data-source-chunk={start}>
      {rows}
    </div>
  );
});
