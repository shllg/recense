import type { DocNavigation, HtmlPosition, RevisionView } from "@recense/contract";
import { Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  ChevronRight,
  FileCode,
  Files,
  FileTerminal,
  FileText,
  LayoutList,
  List,
  MessageSquare,
  ShieldCheck,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { formatBytes } from "../../lib/bytes.ts";
import { opinionLabel, threadCounts } from "../../lib/contributors.ts";
import { plural } from "../../lib/count.ts";
import { docFilename, docTitle } from "../../lib/doc-navigation.ts";
import { docTldrRange } from "../../lib/doc-tldr.ts";
import { docKey, docView, type ReadingDoc, threadOnDoc } from "../../lib/doc-view.ts";
import { keepItemsOrigin } from "../../lib/item-query-url.ts";
import { useLayout } from "../../lib/layout.ts";
import { useReadOnlyReview } from "../../lib/read-only-review.ts";
import { focusReadingTarget } from "../../lib/reading-focus.ts";
import { tabPositionKey } from "../../lib/reading-position.ts";
import { leaveReviewSpot } from "../../lib/review-link.ts";
import type { PassageJump } from "../../lib/use-link-landing.ts";
import type { ReadingEntry } from "../../lib/use-reading-trail.ts";
import type { ReviewSearch } from "../../router.tsx";
import { ContributorCount } from "../status/ContributorCount.tsx";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { BlockReader, type ReaderGroup, type ReaderProps } from "./BlockReader.tsx";
import { DashOutline } from "./DashOutline.tsx";
import { DocContents, useCurrentHeading } from "./DocContents.tsx";
import { GlossaryTerms } from "./GlossaryTerms.tsx";
import { HtmlDocFrame, type HtmlNavigation } from "./HtmlDocFrame.tsx";
import { IssueCards } from "./IssueCards.tsx";
import { PdfDoc } from "./PdfDoc.tsx";
import { PdfPreviews } from "./PdfPreviews.tsx";
import { ReadingMenu } from "./ReadingMenu.tsx";
import { SourceView } from "./SourceView.tsx";

type DocViewProps = ReaderProps & {
  entry?: ReadingEntry;
  returning?: boolean;
  headingTarget?: string;
  visit?: unknown;
  docs: ReadingDoc[];
  repoUrl?: string | null;
  issueRefs?: RevisionView["issueRefs"];
  openDoc?: ReadingDoc;
  search: ReviewSearch;
  targeted: boolean;
  onOpenDoc: (doc: ReadingDoc) => void;
  navigation?: HtmlNavigation;
  composingPath?: string;
  jump?: PassageJump;
  onHeading?: (id: string) => void;
  back?: { title: string; go: () => void };
};

export function DocView(props: DocViewProps) {
  return (
    <PdfPreviews key={`${props.reviewId}:${props.revision}`} docs={props.docs}>
      <DocContent {...props} />
    </PdfPreviews>
  );
}

function DocContent({
  docs,
  repoUrl,
  issueRefs,
  openDoc,
  search,
  targeted,
  onOpenDoc,
  navigation,
  composingPath,
  jump,
  onHeading = () => {},
  back,
  entry,
  returning = false,
  headingTarget,
  visit,
  ...props
}: DocViewProps) {
  const phone = useLayout() === "phone";
  const root = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  // Only the open Markdown doc's rendered blocks (and the contents rail) live in the body.
  const body = useRef<HTMLDivElement>(null);
  const readOnly = useReadOnlyReview();
  const blockHref = (path: string, blockId: string) => {
    if (readOnly) return `#block-${blockId}`;
    const params = new URLSearchParams();
    if (search.rev !== undefined) params.set("rev", String(search.rev));
    params.set("tab", "docs");
    params.set("doc", path);
    if (search.view !== undefined) params.set("view", String(search.view));
    return `/r/${encodeURIComponent(props.reviewId)}?${params}#block-${blockId}`;
  };
  useEffect(() => {
    const element = bar.current;
    if (!element || !openDoc?.path) return;
    const resize = new ResizeObserver(() => {
      const height = element.getBoundingClientRect().height;
      if (height) root.current?.style.setProperty("--doc-bar-height", `${height}px`);
    });
    resize.observe(element);
    return () => resize.disconnect();
  }, [openDoc?.path]);
  const [filter, setFilter] = useState("");
  const markdownHeading = useCurrentHeading(root, openDoc?.kind === "markdown" ? openDoc : undefined);
  const [htmlHeading, setHtmlHeading] = useState<{ path: string; heading: number | null }>();
  const [commentsOpen, setCommentsOpen] = useState(false);
  const commentsButton = useRef<HTMLButtonElement>(null);
  const onPosition = useCallback(
    (position: HtmlPosition) => {
      if (openDoc) setHtmlHeading({ path: openDoc.path, heading: position.heading });
    },
    [openDoc],
  );
  const currentHeading =
    openDoc?.kind === "html"
      ? htmlHeading?.path === openDoc.path && htmlHeading.heading !== null
        ? String(htmlHeading.heading)
        : undefined
      : markdownHeading;
  const headings = useMemo(
    () =>
      openDoc?.kind === "source" || openDoc?.kind === "pdf"
        ? []
        : openDoc?.kind === "html"
          ? (openDoc.headings ?? []).map((heading, index) => ({ ...heading, id: String(index) }))
          : (openDoc?.headings?.flatMap((heading) => (heading.id ? [{ ...heading, id: heading.id }] : [])) ?? []),
    [openDoc],
  );
  const frameReading = useMemo(
    () =>
      entry && openDoc?.kind === "html"
        ? {
            key: tabPositionKey(props.reviewId, "docs", props.revision, openDoc, search.view),
            entry,
            returning,
            target: headingTarget,
            visit,
          }
        : undefined,
    [entry, openDoc, props.reviewId, props.revision, search.view, returning, headingTarget, visit],
  );
  const docCounts = (doc?: ReadingDoc) =>
    threadCounts(props.threads.filter((thread) => thread.state !== "resolved" && doc && threadOnDoc(thread, doc)));
  const { all: commentCount, opinions } = docCounts(openDoc);
  const hasContents = headings.length >= 3;
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const rows = useRef(new Map<string, HTMLAnchorElement>());
  const previous = useRef<{ path?: string; doc?: string } | null>(null);
  const [destination, setDestination] = useState<DocNavigation>();
  const path = openDoc?.path;
  const key = openDoc ? docKey(openDoc) : undefined;
  const selectedKey = `${search.view ?? "rendered"}:${search.doc ?? ""}`;
  useEffect(() => {
    const last = previous.current;
    previous.current = { path: key, doc: selectedKey };
    if (last && last.path !== key) setCommentsOpen(false);
    if (last && key === last.path) return;
    const focusNavigation = last && last.doc !== selectedKey && !targeted;
    setDestination((current) => (current?.path === path ? current : undefined));
    if (path) {
      if (last && openDoc?.kind === "source" && !targeted) {
        const scroller = root.current?.closest<HTMLElement>("[data-reading-scroll]");
        if (scroller) scroller.scrollTop = 0;
      }
      if (focusNavigation) focusReadingTarget(heading.current);
    } else if (last?.path && focusNavigation) {
      const row = rows.current.get(last.path);
      focusReadingTarget(row);
      row?.scrollIntoView?.({ block: "nearest" });
    }
  }, [path, key, selectedKey, targeted, openDoc?.kind]);
  const follow = (next: DocNavigation) => {
    const doc = docs.find((doc) => doc.path === next.path && doc.kind !== "source");
    if (!doc || docKey(doc) === key) return;
    setDestination(doc.kind === "html" && next.fragment ? next : undefined);
    onOpenDoc(doc);
  };
  const content =
    openDoc?.kind === "html" ? (
      <HtmlDocFrame
        key={openDoc.contentUrl}
        {...props}
        path={openDoc.path}
        contentUrl={openDoc.contentUrl}
        repoUrl={repoUrl}
        issueRefs={issueRefs}
        changes={openDoc.changes}
        look={openDoc.look}
        colorScheme={openDoc.colorScheme}
        images={openDoc.images}
        navigation={navigation}
        jump={jump}
        docNavigation={destination?.path === openDoc.path ? destination : undefined}
        onNavigate={follow}
        composerOpen={composingPath === openDoc.path}
        headings={openDoc.headings}
        docPaths={docs.filter((doc) => doc.kind !== "source").map((doc) => doc.path)}
        reading={frameReading}
        onPosition={onPosition}
        commentsOpen={commentsOpen}
        onCommentsOpenChange={setCommentsOpen}
        returnFocus={() => commentsButton.current}
      />
    ) : undefined;
  const groups = useMemo<ReaderGroup[]>(
    () =>
      openDoc
        ? [
            {
              key: openDoc.path,
              id: `doc-${openDoc.path}`,
              labelledBy: headingId,
              path: openDoc.path,
              blocks: openDoc.kind === "markdown" ? openDoc.blocks : [],
              tldr: openDoc.kind === "markdown" ? docTldrRange(openDoc.blocks) : undefined,
              content,
            },
          ]
        : [],
    [openDoc, headingId, content],
  );
  if (!openDoc) {
    const docRow = (doc: ReadingDoc) => {
      const title = docTitle(doc);
      return (
        <li key={docKey(doc)}>
          <Link
            ref={(node) => {
              if (node) rows.current.set(docKey(doc), node);
              else rows.current.delete(docKey(doc));
            }}
            state={keepItemsOrigin}
            to="/r/$reviewId"
            params={{ reviewId: props.reviewId }}
            search={{
              ...leaveReviewSpot(search),
              tab: "docs",
              doc: doc.path,
              view: docView(doc, search.view),
              thread: undefined,
            }}
            hash=""
            className="em-doc-row grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-lg border border-line-1 bg-surface px-3.5 py-3 text-fg-2 no-underline hover:border-line-2 hover:bg-sunken"
          >
            <Icon icon={doc.kind === "source" ? FileTerminal : doc.kind === "html" ? FileCode : FileText} size={18} />
            <span className="flex min-w-0 flex-col gap-[3px]">
              <span dir="auto" className="truncate font-sans text-14 leading-[1.3] font-semibold text-fg-1">
                {title}
              </span>
              <span dir="auto" className="em-doc-path truncate text-fg-3">
                {doc.path}
              </span>
              {doc.kind === "pdf" && (
                <span className="text-fg-3 [font:var(--type-meta)]">
                  {formatBytes(doc.bytes)}
                  {doc.pages !== null && ` · ${doc.pages} ${doc.pages === 1 ? "page" : "pages"}`}
                </span>
              )}
              {doc.kind === "source" && <span className="text-fg-3 [font:var(--type-meta)]">Source</span>}
            </span>
            <Icon icon={ChevronRight} size={16} />
          </Link>
        </li>
      );
    };
    const documents = docs.filter((doc) => doc.kind !== "pdf");
    const resources = docs.filter((doc) => doc.kind === "pdf");
    return (
      <div className="p-4">
        <h2 className="sr-only">Docs</h2>
        {documents.length > 0 && <ul className="flex flex-col gap-2">{documents.map(docRow)}</ul>}
        {resources.length > 0 && (
          <section aria-label="Resources">
            <h2 className="my-3 text-14 font-semibold text-fg-1">Resources</h2>
            <ul className="flex flex-col gap-2">{resources.map(docRow)}</ul>
          </section>
        )}
      </div>
    );
  }
  return (
    <div
      ref={root}
      className="em-doc-view"
      data-layout={openDoc.kind === "html" || openDoc.kind === "pdf" ? "original" : undefined}
      data-contents={hasContents ? "" : undefined}
    >
      <div ref={bar} className="em-doc-bar sticky z-(--z-sticky) border-b border-line-1 bg-surface">
        <div className="em-doc-title">
          <h2 ref={heading} id={headingId} title={openDoc.path} tabIndex={-1} dir="auto">
            {docTitle(openDoc)}
          </h2>
          <div className="em-doc-path" dir="auto">
            {openDoc.kind === "pdf" ? openDoc.path : docFilename(openDoc, docs)}
          </div>
        </div>
        <div className="em-doc-controls">
          {back && (
            <Button variant="ghost" className="em-doc-control" aria-label={`Back to ${back.title}`} onClick={back.go}>
              <Icon icon={ArrowLeft} />
              <span className="em-doc-control-label" dir="auto">
                Back to {back.title}
              </span>
            </Button>
          )}
          {(docs.length > 1 || openDoc.kind === "pdf") && (
            <ReadingMenu label="Docs" icon={Files}>
              {(pick) => (
                <>
                  {docs.length > 8 && (
                    <input
                      className="em-doc-filter"
                      aria-label="Filter docs"
                      value={filter}
                      onChange={(event) => setFilter(event.target.value)}
                    />
                  )}
                  <ul className="em-doc-options">
                    {docs
                      .filter((doc) => `${docTitle(doc)} ${doc.path}`.toLowerCase().includes(filter.toLowerCase()))
                      .map((doc) => {
                        const { all: count, opinions } = docCounts(doc);
                        return (
                          <li key={docKey(doc)}>
                            <button
                              type="button"
                              aria-current={docKey(doc) === key ? "page" : undefined}
                              onClick={() =>
                                pick(() => {
                                  setFilter("");
                                  onOpenDoc(doc);
                                  if (docKey(doc) === key) focusReadingTarget(heading.current);
                                })
                              }
                            >
                              <span>
                                <span dir="auto">{docTitle(doc)}</span>
                                <small dir="auto">{docFilename(doc, docs)}</small>
                                {doc.kind === "source" && <small>Source</small>}
                              </span>
                              <span>
                                {count} open {plural(count, "comment")}
                                <ContributorCount opinions={opinions} />
                              </span>
                            </button>
                          </li>
                        );
                      })}
                  </ul>
                </>
              )}
            </ReadingMenu>
          )}
          {(openDoc.kind === "html" || openDoc.kind === "pdf") && (
            <Button
              ref={commentsButton}
              variant="ghost"
              className="em-doc-control"
              aria-label={`Comments (${commentCount})${opinions ? `, ${opinionLabel(opinions)}` : ""}`}
              aria-haspopup="dialog"
              aria-expanded={commentsOpen}
              onClick={() => setCommentsOpen(true)}
            >
              <Icon icon={MessageSquare} />
              <span className="em-doc-control-label">Comments ({commentCount})</span>
              <ContributorCount opinions={opinions} />
            </Button>
          )}
          {hasContents && phone && (
            <ReadingMenu label="Contents" icon={List}>
              {(pick) => (
                <DocContents headings={headings} current={currentHeading} onPick={(id) => pick(() => onHeading(id))} />
              )}
            </ReadingMenu>
          )}
          {(docs.length > 1 || openDoc.kind === "pdf") && (
            <Button asChild variant="ghost" className="em-doc-control">
              <Link
                state={keepItemsOrigin}
                to="/r/$reviewId"
                aria-label="All docs"
                params={{ reviewId: props.reviewId }}
                search={{
                  ...leaveReviewSpot(search),
                  tab: "docs",
                  doc: undefined,
                  view: docView(undefined, search.view),
                  thread: undefined,
                }}
                hash=""
              >
                <Icon icon={LayoutList} />
                <span className="em-doc-control-label">All docs</span>
              </Link>
            </Button>
          )}
        </div>
        {(openDoc.kind === "html" || openDoc.kind === "pdf") && !phone && (
          <p className="flex items-center gap-1.5 text-fg-3 [font:var(--type-meta)]">
            <Icon icon={ShieldCheck} size={13} />
            Sandboxed, scripts off
          </p>
        )}
      </div>
      <div ref={body} className="em-doc-body" data-reading-doc={openDoc.path}>
        {openDoc.kind === "pdf" ? (
          <PdfDoc
            key={openDoc.path}
            {...props}
            doc={openDoc}
            navigation={navigation}
            composerOpen={composingPath === openDoc.path}
            commentsOpen={commentsOpen}
            onCommentsOpenChange={setCommentsOpen}
            returnFocus={() => commentsButton.current}
          />
        ) : openDoc.kind === "source" ? (
          <SourceView key={docKey(openDoc)} {...props} doc={openDoc} />
        ) : openDoc.kind === "html" ? (
          content
        ) : (
          <BlockReader key={docKey(openDoc)} {...props} groups={groups} />
        )}
        {hasContents && !phone && (
          <aside className="em-dash-rail">
            <DashOutline
              label="Document contents"
              items={headings.map((heading) => ({ id: heading.id, label: heading.text, level: heading.level }))}
              current={currentHeading}
              onPick={onHeading}
            />
          </aside>
        )}
      </div>
      {/* After the body, so its ref is set when the card's layout effect reads it. */}
      {openDoc.kind === "markdown" && (
        <>
          <GlossaryTerms root={body} terms={openDoc.terms} href={(blockId) => blockHref(openDoc.path, blockId)} />
          <IssueCards root={body} repoUrl={repoUrl} refs={issueRefs} scope="blocks" />
        </>
      )}
    </div>
  );
}
