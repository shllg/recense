import type {
  CheckedKind,
  NeedsYouKind,
  QuestionOption,
  RenderedBlock,
  RevisionView,
  Target,
  TopicMeta,
} from "@recense/contract";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { sectionEnd } from "../../lib/block-section.ts";
import { useCommentSurface } from "../../lib/comment-offer.tsx";
import { changeRequest } from "../../lib/comments.ts";
import { claimDraft } from "../../lib/composer-owner.ts";
import type { ThreadCounts } from "../../lib/contributors.ts";
import { draftKey } from "../../lib/drafts.ts";
import { useLayout } from "../../lib/layout.ts";
import { useReadOnlyReview } from "../../lib/read-only-review.ts";
import { focusReadingTarget } from "../../lib/reading-focus.ts";
import { revealReadingTarget } from "../../lib/reading-reveal.ts";
import type { ReviewLinkSpot } from "../../lib/review-link.ts";
import { blockAnchor, selectionToAnchor } from "../../lib/selection.ts";
import { paragraphHint } from "../../lib/shortcuts.ts";
import { useBlockJump } from "../../lib/thread-jump.ts";
import { useShortcutHints } from "../../lib/use-shortcut.tsx";
import type { DepthLayer } from "../../lib/writeup-sections.ts";
import { AnchoredComposer, canRestoreInlineFocus } from "../threads/Composer.tsx";
import { useAgentNoteRefs } from "./agent-note-refs.ts";
import { Block } from "./Block.tsx";
import type { ThreadJump } from "./BlockThreads.tsx";
import { Lightbox } from "./Lightbox.tsx";
import { NeedsYouRow } from "./NeedsYouRow.tsx";
import { ReadingGroup } from "./ReadingGroup.tsx";
import { ReadingThreads } from "./ReadingThreads.tsx";
import { threadAtPoint } from "./reader-thread-ranges.ts";
import { type LightboxItem, RemovedMedia, useScreenshots } from "./screenshots.ts";
import { hiddenByFold, useParagraphPicks } from "./use-paragraph-picks.ts";
import { useReaderThreads } from "./use-reader-threads.ts";
import { WriteupDetails } from "./WriteupDetails.tsx";

const emptyFiles: RevisionView["files"] = [];
function paragraphTarget(block: RenderedBlock, path?: string) {
  const anchor = blockAnchor(block);
  if (!anchor.quote) return;
  return path === undefined
    ? { kind: "writeup-span" as const, ...anchor }
    : { kind: "doc-span" as const, path, ...anchor };
}

export type ReaderProps = {
  reviewId: string;
  revision: number;
  changedBlocks: RevisionView["changedBlocks"];
  threads: RevisionView["threads"];
  topics?: RevisionView["topics"];
  removedMedia?: RevisionView["removedMedia"];
  resolvedBlockId?: string;
  resumedBlockId?: string;
  activeThreadId?: string;
  threadJump?: ThreadJump;
};
type ReaderProof = { key: string; kind: CheckedKind; label: string; blocks: RenderedBlock[] };
export type ReaderFact = {
  key: string;
  label: string;
  blocks?: RenderedBlock[];
  proofs?: ReaderProof[];
  content?: ReactNode;
  hideLabel?: boolean;
  fold?: { key: string; summary: string };
};
export type ReaderGroup = {
  key: string;
  layer?: DepthLayer;
  id?: string;
  heading?: ReactNode;
  labelledBy?: string;
  blocks: RenderedBlock[];
  proofs?: ReaderProof[];
  /** The Markdown doc's TL;DR section, including its heading and excluding the next section. */
  tldr?: { start: number; end: number };
  path?: string;
  content?: ReactNode;
  topic?: TopicMeta;
  rank?: number;
  commentCounts?: ThreadCounts;
  presentation?:
    | "tldr"
    | "newInRevision"
    | "needsYou"
    | "decisions"
    | "glossary"
    | "outOfScope"
    | "whereToLook"
    | "context"
    | "facts"
    | "pair";
  news?: { key: string; blocks: RenderedBlock[]; jump?: ReactNode }[];
  needs?: {
    key: string;
    kind: NeedsYouKind;
    label: string;
    blocks: RenderedBlock[];
    jump?: ReactNode;
    question?: { id: string; open: boolean; options?: QuestionOption[]; thread?: RevisionView["threads"][number] };
  }[];
  removedAnswers?: ReactNode;
  action?: ReactNode;
  meta?: ReactNode;
  files?: ReactNode;
  factGroups?: { key: string; label: string; facts: ReaderFact[] }[];
  subsections?: {
    key: string;
    heading: string;
    kind: "why" | "example" | "body" | "matters";
    blocks: RenderedBlock[];
  }[];
};
export function groupBlocks(group: ReaderGroup) {
  return [
    ...group.blocks,
    ...(group.news?.flatMap((item) => item.blocks) ?? []),
    ...(group.needs?.flatMap((item) => item.blocks) ?? []),
    ...(group.subsections?.flatMap((section) => section.blocks) ?? []),
    ...(group.factGroups?.flatMap((factGroup) => factGroup.facts.flatMap((fact) => fact.blocks ?? [])) ?? []),
  ];
}
export function BlockReader({
  reviewId,
  revision,
  changedBlocks,
  threads,
  topics,
  groups,
  resolvedBlockId,
  resumedBlockId,
  activeThreadId,
  threadJump,
  files = emptyFiles,
  removedMedia,
  onNote,
  lead,
  footer,
}: ReaderProps & {
  groups: ReaderGroup[];
  footer?: { group: string | undefined; content: ReactNode };
  lead?: ReactNode;
  files?: RevisionView["files"];
  onNote?: (id: string) => void;
}) {
  const readOnly = useReadOnlyReview();
  const removed = useMemo(
    () => (removedMedia?.length ? new Map(removedMedia.map(({ url, removedAt }) => [url, removedAt])) : undefined),
    [removedMedia],
  );
  const headingBase = useId();
  const hintId = useId();
  const hint = paragraphHint(useShortcutHints()("thread.comment").kbd);
  const root = useRef<HTMLDivElement>(null);
  useAgentNoteRefs(root, groups, files, onNote);
  const { offer, propose, dismiss, copySpot, bar, guardUntil, mouseHeld } = useCommentSurface(root);
  const copyAction = (spot: ReviewLinkSpot) => copySpot && (() => copySpot({ reviewId, revision, spot }));
  const editorWrapper = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [formTarget, setFormTarget] = useState<Target | null>(null);
  const composing = formTarget !== null;
  const phone = useLayout() === "phone";
  const hashBlock = useBlockJump();
  const jumpId = resolvedBlockId ?? hashBlock;
  const blocksById = useMemo(
    () =>
      new Map(
        groups.flatMap((group) => groupBlocks(group).map((block) => [block.id, { block, path: group.path }] as const)),
      ),
    [groups],
  );
  const { gallery, closeGallery } = useScreenshots(
    root,
    () => dismiss(),
    (blockId) => {
      const block = blocksById.get(blockId)?.block;
      return block?.kind === "diagram" ? (block.source ?? block.text) : undefined;
    },
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: A gallery snapshot expires when the review, revision or removed media change.
  useLayoutEffect(() => closeGallery(), [reviewId, revision, removedMedia, closeGallery]);
  const openComposer = (next: Target, from?: HTMLElement) => {
    if (readOnly) return;
    readingThreads.close();
    opener.current =
      from ??
      (document.activeElement instanceof HTMLElement && root.current?.contains(document.activeElement)
        ? document.activeElement
        : null);
    claimDraft(draftKey(reviewId, next), "reading");
    setFormTarget(next);
    dismiss();
  };
  const changes = new Map(changedBlocks.map((block) => [block.blockId, block.revision]));
  const latestChange = (blocks: RenderedBlock[]) =>
    blocks.reduce((latest, block) => Math.max(latest, changes.get(block.id) ?? 0), 0) || undefined;
  const screenshotTarget = (item: LightboxItem) => {
    const entry = blocksById.get(item.blockId);
    return entry && paragraphTarget(entry.block, entry.path);
  };
  const blockThreads = useMemo(() => {
    const byBlock = new Map<string, RevisionView["threads"]>();
    for (const thread of threads) {
      if (thread.placement.status !== "placed") continue;
      const location = thread.placement.location;
      if (!("blockId" in location) || !blocksById.has(location.blockId)) continue;
      const path = blocksById.get(location.blockId)?.path;
      if (
        path === undefined ? location.kind !== "writeup-span" : location.kind !== "doc-span" || location.path !== path
      )
        continue;
      const group = byBlock.get(location.blockId) ?? [];
      group.push(thread);
      byBlock.set(location.blockId, group);
    }
    // Row answers are whole-passage jumps. They have no text range to highlight.
    for (const group of groups) {
      for (const row of group.needs ?? []) {
        const thread = row.question?.thread;
        const first = row.blocks[0];
        if (!first || thread?.placement.status !== "placed") continue;
        const placed = byBlock.get(first.id) ?? [];
        placed.push(thread);
        byBlock.set(first.id, placed);
      }
    }
    return byBlock;
  }, [threads, blocksById, groups]);
  const topicThreads = useMemo(() => {
    const byTopic = new Map<string, RevisionView["threads"]>();
    for (const thread of threads) {
      if (thread.placement.status !== "placed" || thread.placement.location.kind !== "topic") continue;
      const slug = thread.placement.location.slug;
      const placed = byTopic.get(slug) ?? [];
      placed.push(thread);
      byTopic.set(slug, placed);
    }
    return byTopic;
  }, [threads]);
  const readingThreads = useReaderThreads({
    root,
    blockThreads,
    topicThreads,
    reviewId,
    revision,
    activeThreadId,
    threadJump,
    composing: composing || !!resumedBlockId,
  });
  // Use the reader's passage order, including whole-block comments before shorter spans.
  const inOrder = new Map<string, RevisionView["threads"]>();
  for (const { thread } of readingThreads.entries) {
    if (thread.placement.status !== "placed" || !("blockId" in thread.placement.location)) continue;
    const { blockId } = thread.placement.location;
    const placed = inOrder.get(blockId) ?? [];
    placed.push(thread);
    inOrder.set(blockId, placed);
  }
  const hasSelectionOffer = offer?.kind === "selection";
  useEffect(() => {
    if (!composing || !hasSelectionOffer || !root.current) return;
    const observer = new MutationObserver(() => {
      if (!editorWrapper.current?.closest(hiddenByFold)) dismiss("selection");
    });
    observer.observe(root.current, { subtree: true, attributes: true, attributeFilter: ["hidden", "open"] });
    return () => observer.disconnect();
  }, [composing, hasSelectionOffer, dismiss]);
  const cancelSelection = () => {
    window.getSelection()?.removeAllRanges();
    dismiss();
  };
  const rememberStop = useParagraphPicks(
    root,
    bar,
    readOnly,
    hintId,
    (block) => {
      const id = block.dataset.pickBlock;
      const entry = id && blocksById.get(id);
      const target = entry && paragraphTarget(entry.block, entry.path);
      if (target)
        propose({
          kind: "pick",
          heading: entry.block.kind === "heading",
          blockId: id,
          quote: target.quote,
          cancel: dismiss,
          comment: () => openComposer(target, block),
          link: { reviewId, revision, spot: target },
          returnFocus: () => readingTarget(block),
        });
    },
    (event) => !!threadAtPoint(readingThreads.entries, event),
    () => dismiss("pick"),
    () => {
      if (!offer) return false;
      offer.cancel();
      return true;
    },
  );
  const capture = useEffectEvent((event?: Event) => {
    const reader = root.current;
    if (!reader || reader.closest("[hidden], [inert]")) return;
    if (event?.target instanceof Node && bar.current?.contains(event.target)) return;
    if (!event && (mouseHeld.current || Date.now() < guardUntil.current)) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || (composing && !editorWrapper.current?.closest(hiddenByFold))) {
      dismiss("selection");
      return;
    }
    const anchor = selectionToAnchor(selection, reader);
    const node = selection.rangeCount ? selection.getRangeAt(0).startContainer : null;
    const block = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>(
      ".em-reading-block, [data-topic-part]",
    );
    if ("error" in anchor) {
      if (anchor.error === "cross-block" || anchor.error === "too-long") {
        propose({
          kind: "selection",
          quote: "",
          error:
            anchor.error === "cross-block" ? "Select text within one paragraph" : "Select at most 2000 characters.",
          cancel: cancelSelection,
          returnFocus: () => readingTarget(block),
        });
      } else dismiss();
      return;
    }
    const path = "blockId" in anchor ? blocksById.get(anchor.blockId)?.path : undefined;
    const target: Target =
      "slug" in anchor
        ? { kind: "topic", ...anchor }
        : path === undefined
          ? { kind: "writeup-span", ...anchor }
          : { kind: "doc-span", path, ...anchor };
    propose({
      kind: "selection",
      quote: anchor.quote,
      link: { reviewId, revision, spot: target },
      comment: () => {
        selection.removeAllRanges();
        openComposer(target, block ?? reader);
      },
      cancel: cancelSelection,
      returnFocus: () => readingTarget(block),
    });
  });
  useEffect(() => {
    if (readOnly) return;
    const element = root.current;
    let timer = 0;
    const changed = () => {
      if (mouseHeld.current || Date.now() < guardUntil.current) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => capture(), 200);
    };
    document.addEventListener("selectionchange", changed);
    document.addEventListener("mouseup", capture);
    element?.addEventListener("keyup", capture);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("selectionchange", changed);
      document.removeEventListener("mouseup", capture);
      element?.removeEventListener("keyup", capture);
    };
  }, [readOnly, mouseHeld, guardUntil]);
  function readingTarget(from?: HTMLElement | null) {
    if (from?.isConnected && !from.closest(hiddenByFold)) {
      if (from.dataset.pickBlock) rememberStop(from);
      else if (from.tabIndex < 0 && !from.hasAttribute("tabindex")) from.tabIndex = -1;
      return from;
    }
    return root.current?.closest<HTMLElement>("[data-reading-scroll]") ?? root.current;
  }
  const returnFocus = () => readingTarget(opener.current);
  const close = () => {
    setFormTarget(null);
    dismiss();
    // On phones Sheet restores focus after its focus trap unmounts.
    if (!phone && canRestoreInlineFocus(editorWrapper.current)) focusReadingTarget(returnFocus());
  };
  const composer = !readOnly && formTarget && (
    <AnchoredComposer
      reviewId={reviewId}
      revision={revision}
      target={formTarget}
      topics={topics}
      onSaved={close}
      onCancel={close}
      returnFocus={returnFocus}
      wrap={(editor) => (
        <div ref={editorWrapper} className="mt-3">
          {editor}
        </div>
      )}
    />
  );
  const renderBlocks = (
    blocks: RenderedBlock[],
    marked: ReadonlySet<string>,
    path?: string,
    presentation?: ReaderGroup["presentation"],
  ) => {
    let request: ReturnType<typeof changeRequest>;
    return blocks.map((block, index) => {
      const changedIn = presentation === "newInRevision" ? undefined : changes.get(block.id);
      const continues = changedIn !== undefined && index > 0 && changes.get(blocks[index - 1]?.id ?? "") === changedIn;
      if (changedIn !== undefined && !continues) {
        const placed: RevisionView["threads"] = [];
        for (let i = index; i < blocks.length; i++) {
          const next = blocks[i];
          if (!next || changes.get(next.id) !== changedIn) break;
          placed.push(...(inOrder.get(next.id) ?? []));
        }
        request = changeRequest(placed, changedIn, (thread) => {
          const entry = readingThreads.entries.find((item) => item.thread === thread);
          // The marker focused itself on press, so closing the view can return there.
          const from = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
          if (entry) readingThreads.open(entry, true, from);
        });
      }
      const target = !readOnly && paragraphTarget(block, path);
      return (
        <Block
          key={block.id}
          block={block}
          jump={marked.has(block.id)}
          drift={presentation === "decisions" && /^drift:/i.test(block.text.trimStart())}
          changedIn={changedIn}
          continuesChange={continues}
          request={changedIn === undefined ? undefined : request}
          commenting={
            resumedBlockId === block.id || (!!formTarget && "blockId" in formTarget && formTarget.blockId === block.id)
          }
          picked={offer?.kind === "pick" && offer.blockId === block.id}
          actions={target ? { comment: () => openComposer(target), copy: copyAction(target) } : undefined}
        >
          {formTarget && "blockId" in formTarget && formTarget.blockId === block.id && composer}
        </Block>
      );
    });
  };
  const renderSource = (
    blocks: RenderedBlock[],
    path?: string,
    presentation?: ReaderGroup["presentation"],
    tldr?: ReaderGroup["tldr"],
  ) => {
    const start = jumpId ? blocks.findIndex((block) => block.id === jumpId) : -1;
    const marked = new Set(start < 0 ? [] : blocks.slice(start, sectionEnd(blocks, start)).map((block) => block.id));
    if (!tldr) return renderBlocks(blocks, marked, path, presentation);
    return (
      <>
        {renderBlocks(blocks.slice(0, tldr.start), marked, path)}
        <div className="em-writeup-card em-doc-tldr">
          {renderBlocks(blocks.slice(tldr.start, tldr.end), marked, path)}
        </div>
        {renderBlocks(blocks.slice(tldr.end), marked, path)}
      </>
    );
  };
  const renderProofsOrBlocks = (
    { proofs, blocks }: Pick<ReaderFact, "proofs" | "blocks">,
    path?: string,
    presentation?: ReaderGroup["presentation"],
  ) =>
    proofs?.length ? (
      <ul className="em-proofs">
        {proofs.map((proof) => (
          <li key={proof.key} className="em-proof" data-proof-kind={proof.kind}>
            <span className="em-proof-kind">{proof.label}</span>
            {renderSource(proof.blocks, path)}
          </li>
        ))}
      </ul>
    ) : (
      renderSource(blocks ?? [], path, presentation)
    );
  const renderNews = (news: NonNullable<ReaderGroup["news"]>, path?: string) => (
    <ul className="em-revision-news">
      {news.map(({ key, blocks, jump }) => (
        <li key={key}>
          {renderSource(blocks, path, "newInRevision")}
          {jump}
        </li>
      ))}
    </ul>
  );
  const detailStart = groups.findIndex((group) => group.layer === "topics" || group.layer === "trail");
  const divide =
    detailStart > 0 &&
    groups.slice(0, detailStart).some((group) => group.layer === "decide" || group.layer === "frame");
  const reader = (
    // biome-ignore lint/a11y/useSemanticElements: Reading groups contain prose and nested interactive controls.
    <div
      role="group"
      aria-label="Paragraphs"
      ref={root}
      tabIndex={-1}
      className="em-reading-column pt-4 pb-8 md:pt-7 md:pb-[72px]"
    >
      {lead}
      {groups.map((group, index) => (
        <Fragment key={`${reviewId}:${revision}:${group.key}`}>
          {divide && index === detailStart && (
            <p className="em-depth-divider">Above: what you approve. Below: detail.</p>
          )}
          <ReadingGroup
            group={group}
            headingId={`${headingBase}-${index}`}
            changedIn={group.presentation === "newInRevision" ? undefined : latestChange(groupBlocks(group))}
            onCommentTopic={(slug, from) => openComposer({ kind: "topic", slug }, from)}
            discussion={group.topic && formTarget?.kind === "topic" && formTarget.slug === group.topic.slug && composer}
          >
            {group.content}
            {group.news && (
              <>
                {renderNews(group.news.slice(0, 4), group.path)}
                {group.news.length > 4 && (
                  <WriteupDetails
                    reviewId={reviewId}
                    revision={revision}
                    sectionKey="newInRevision-more"
                    summary={`and ${group.news.length - 4} more`}
                  >
                    {renderNews(group.news.slice(4), group.path)}
                  </WriteupDetails>
                )}
              </>
            )}
            {group.needs && (
              <dl className="em-writeup-facts em-needs-you">
                {group.needs.map(({ key, kind, label, blocks, jump, question }) => (
                  <div key={key} className="em-writeup-fact" data-needs-kind={kind}>
                    <dt>{label}</dt>
                    <dd>
                      {renderSource(blocks, group.path)}
                      {jump}
                      {question && (
                        <NeedsYouRow
                          {...question}
                          reviewId={reviewId}
                          revision={revision}
                          kind={kind}
                          blockIds={blocks.map((block) => block.id)}
                        />
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
            {group.removedAnswers}
            {group.tldr
              ? renderSource(group.blocks, group.path, group.presentation, group.tldr)
              : renderProofsOrBlocks(group, group.path, group.presentation)}
            {group.factGroups?.map((factGroup) => (
              <div key={factGroup.key} className="em-writeup-fact-group" data-fact-group={factGroup.key}>
                {group.factGroups && group.factGroups.length > 1 && (
                  <h3 className="em-writeup-kicker">{factGroup.label}</h3>
                )}
                <dl className="em-writeup-facts">
                  {factGroup.facts.map((fact) => (
                    <div
                      key={fact.key}
                      className="em-writeup-fact"
                      data-fact={fact.key}
                      data-hide-label={fact.hideLabel ? "" : undefined}
                    >
                      <dt>{fact.label}</dt>
                      <dd>
                        {fact.content}
                        {fact.fold ? (
                          <WriteupDetails
                            reviewId={reviewId}
                            revision={revision}
                            sectionKey={fact.fold.key}
                            summary={fact.fold.summary}
                            changedIn={latestChange(fact.blocks ?? [])}
                          >
                            {renderProofsOrBlocks(fact, group.path)}
                          </WriteupDetails>
                        ) : (
                          renderProofsOrBlocks(fact, group.path)
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
            {group.subsections?.map((section) =>
              section.kind === "body" ? (
                <WriteupDetails
                  key={section.key}
                  reviewId={reviewId}
                  revision={revision}
                  sectionKey={section.key}
                  changedIn={latestChange(section.blocks)}
                >
                  {renderSource(section.blocks, group.path)}
                </WriteupDetails>
              ) : (
                <div key={section.key} className={`em-writeup-${section.kind}`}>
                  <h3 className={section.kind === "why" ? "sr-only" : "em-writeup-kicker"}>{section.heading}</h3>
                  {renderSource(section.blocks, group.path)}
                </div>
              ),
            )}
            {group.files}
            {footer?.group === group.key && footer.content}
          </ReadingGroup>
        </Fragment>
      ))}
      <ReadingThreads
        state={readingThreads}
        root={root}
        reviewId={reviewId}
        revision={revision}
        changedBlocks={changedBlocks}
        topics={topics}
      />
      {gallery && (
        <Lightbox
          gallery={gallery}
          onClose={closeGallery}
          focusFallback={(item) => readingTarget(item.element.closest<HTMLElement>("[data-block-id]"))}
          actionsFor={(item) => {
            const next = screenshotTarget(item);
            if (!next) return;
            return {
              comment: () => {
                if (item.element.isConnected) revealReadingTarget(item.element);
                openComposer(next, item.element);
              },
              copy: copyAction(next),
            };
          }}
        />
      )}
    </div>
  );
  return (
    <>
      <RemovedMedia value={removed}>{reader}</RemovedMedia>
      <span hidden id={hintId}>
        {hint}
      </span>
    </>
  );
}
