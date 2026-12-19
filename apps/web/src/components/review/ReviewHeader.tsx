import type { ReviewView, RevisionView } from "@recense/contract";
import { FileText, GitBranch } from "lucide-react";
import { type ReactNode, type Ref, useEffect, useState } from "react";
import { plural } from "../../lib/count.ts";
import { reviewLineTotals } from "../../lib/diff-totals.ts";
import { docsCount } from "../../lib/doc-view.ts";
import { usesOpeningCard } from "../../lib/writeup-facts.ts";
import { LineTotals } from "../diff/LineTotals.tsx";
import type { DiffCounts } from "../diff/presentation.ts";
import { AgentStatus, agentStatusOf } from "../status/AgentStatus.tsx";
import { OriginBadge } from "../status/OriginBadge.tsx";
import { SnoozeBadge, StateBadge } from "../status/StateBadge.tsx";
import { TagLinks } from "../TagLinks.tsx";
import { Banner } from "../ui/Banner.tsx";
import { CopyTextMenu } from "../ui/CopyTextMenu.tsx";
import { Icon } from "../ui/Icon.tsx";
import { LinkChip, RelatedReviews, reviewArea, safeLinks } from "./ReviewFacts.tsx";
import { RevisionPicker } from "./RevisionPicker.tsx";

interface HeaderProps {
  review: ReviewView;
  revision?: RevisionView;
  counts: ReadonlyMap<string, DiffCounts>;
  seq: number;
  ready: number;
  phone: boolean;
  titleRef: Ref<HTMLHeadingElement>;
  onRevisionChange: (seq: number) => void;
  actionsSlot?: Ref<HTMLDivElement>;
  depthSlot?: (element: HTMLDivElement | null) => void;
}

export function RevisionReady({
  seq,
  ready,
  onRevisionChange,
  children,
}: Pick<HeaderProps, "seq" | "ready" | "onRevisionChange"> & { children?: ReactNode }) {
  if (ready <= seq) return null;
  return (
    <Banner tone="info" actionLabel="Show" onAction={() => onRevisionChange(ready)}>
      Revision {ready} is ready.
      {children}
    </Banner>
  );
}

export function ReviewHeader(props: HeaderProps) {
  const { review, seq, ready, phone, titleRef, onRevisionChange, actionsSlot } = props;
  const agent = agentStatusOf(review);
  // The same minute clock the inbox rows use, so "Picked up 5m" stays current.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(interval);
  }, []);
  const agentStatus = agent && agent !== "approved" && (
    <AgentStatus status={agent} pickedUpAt={review.pickedUpAt} now={now} className="font-normal text-fg-3" />
  );
  return (
    <div
      className={`flex shrink-0 flex-col gap-1 border-b border-line-1 bg-surface ${phone ? "px-4 py-3" : "px-4 py-2"}`}
    >
      {phone ? (
        <PhoneHeader {...props} agentStatus={agentStatus} />
      ) : (
        <section
          aria-label="Review header"
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 whitespace-nowrap"
        >
          <h1
            ref={titleRef}
            tabIndex={-1}
            title={review.title}
            className="m-0 min-w-[7.5rem] max-w-full flex-[1_1_7.5rem] truncate text-[17px] font-semibold leading-[1.3] tracking-[-0.01em] text-fg-1"
          >
            {review.title}
          </h1>
          {agentStatus}
          {review.state !== "open" && <StateBadge state={review.state} />}
          {review.snoozed && <SnoozeBadge until={review.snoozedUntil} now={now} />}
          <RevisionPicker review={review} seq={seq} onChange={onRevisionChange} />
          <div ref={actionsSlot} className="ml-auto shrink-0" />
        </section>
      )}
      {review.importedAt && (
        <p className="m-0 wrap-anywhere text-fg-3 [font:var(--type-meta)]">
          Copied from {review.origin.name} on {new Date(review.importedAt).toLocaleDateString()}. Comments, Sends and
          approvals before then were made there.
        </p>
      )}
      <RevisionReady seq={seq} ready={ready} onRevisionChange={onRevisionChange} />
    </div>
  );
}

function PhoneHeader({
  review,
  revision,
  counts,
  seq,
  titleRef,
  onRevisionChange,
  depthSlot,
  agentStatus,
}: HeaderProps & { agentStatus: ReactNode }) {
  const safe = safeLinks(revision?.links);
  const openingCard = revision !== undefined && usesOpeningCard(revision.writeup);
  const links = openingCard ? safe.filter((link) => link.kind !== "pr" && link.kind !== "issue") : safe;
  const related = openingCard ? safe.filter((link) => link.kind === "pr" || link.kind === "issue") : [];
  const area = reviewArea(revision);
  const breadcrumb = [review.project, area].filter((item): item is string => item != null);
  const total = revision ? reviewLineTotals(revision, counts) : null;
  const docCount = docsCount(revision);
  const noCodeChanges = revision && !revision.files.some((file) => file.role === "diff");
  const metaItem = "inline-flex min-w-0 items-center gap-1.25 wrap-anywhere";
  const separator = (
    <span aria-hidden="true" className="text-line-strong">
      ·
    </span>
  );
  const breadcrumbNav = openingCard && (breadcrumb.length > 0 || related.length > 0) && (
    <nav aria-label="Breadcrumb" className="text-fg-3 [font:var(--type-meta)]">
      <ol className="m-0 flex min-w-0 list-none flex-wrap items-center gap-1.5 p-0">
        {breadcrumb.map((item, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: project and area have fixed positions and can share text.
          <li key={index} className="flex min-w-0 items-center gap-1.5">
            {index > 0 && <span aria-hidden="true">›</span>}
            <span dir="auto" className="min-w-0 overflow-hidden wrap-anywhere">
              {item}
            </span>
          </li>
        ))}
        {related.map((link, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two links may share a URL; the list never reorders.
          <li key={`${index}:${link.url}`} className="flex min-w-0 max-w-full items-center gap-1.5">
            {(breadcrumb.length > 0 || index > 0) && <span aria-hidden="true">›</span>}
            <LinkChip link={link} />
          </li>
        ))}
      </ol>
    </nav>
  );
  const linksList = links.length > 0 && (
    <ul
      aria-label="Links"
      className="m-0 flex min-w-0 list-none flex-wrap items-center gap-1.5 p-0 text-12 leading-[1.2]"
    >
      {links.map((link, index) => (
        <li
          // biome-ignore lint/suspicious/noArrayIndexKey: two links may share a URL; the list never reorders.
          key={`${index}:${link.url}`}
          className="min-w-0 max-w-full"
        >
          <LinkChip link={link} />
        </li>
      ))}
    </ul>
  );
  const statusBadges = (
    <>
      {review.state !== "open" && (
        <>
          {separator}
          <StateBadge state={review.state} />
        </>
      )}
      {review.snoozed && (
        <>
          {separator}
          <SnoozeBadge until={review.snoozedUntil} now={Date.now()} />
        </>
      )}
      {agentStatus && (
        <>
          {separator}
          {agentStatus}
        </>
      )}
    </>
  );
  const contextRow = (
    <div className="flex flex-wrap items-center gap-2 text-fg-3 [font:var(--type-meta)]">
      <span className="inline-flex min-w-0 items-center gap-1.5 wrap-anywhere">
        <OriginBadge origin={review.origin} dot className="size-[7px] opacity-85" />
        {review.origin.name}
      </span>
      {!openingCard && review.project !== null && (
        <>
          {separator}
          <span dir="auto" className="min-w-0 wrap-anywhere">
            {review.project}
          </span>
        </>
      )}
      {statusBadges}
      {review.related.length > 0 && (
        <>
          {" "}
          <RelatedReviews entries={review.related} />
        </>
      )}
      {depthSlot && <div ref={depthSlot} className="em-depth-slot" />}
      {review.tags[0] && (
        <>
          {separator}
          <span className={metaItem}>
            Tags: <TagLinks tags={review.tags} limit={1} />
          </span>
        </>
      )}
    </div>
  );
  return (
    <>
      {breadcrumbNav}
      <div className="flex items-center gap-3">
        <CopyTextMenu
          text={review.title}
          noun="title"
          heading={{
            as: "h1",
            ref: titleRef,
            tabIndex: -1,
            className:
              "m-0 min-w-0 flex-[1_1_240px] text-[17px] font-semibold leading-[1.3] tracking-[-0.01em] text-fg-1",
          }}
          trigger={{
            className: "block w-full border-0 bg-transparent p-0 text-start [font:inherit] [color:inherit]",
            children: <span className="block truncate">{review.title}</span>,
          }}
          blocks={[
            {
              content: review.title,
              className:
                "px-2.5 pt-2 pb-1 font-sans text-13 whitespace-pre-wrap text-fg-1 [overflow-wrap:anywhere] select-text",
            },
          ]}
        />
        <RevisionPicker compact review={review} seq={seq} onChange={onRevisionChange} />
      </div>
      {contextRow}
      {(review.branch || noCodeChanges || total) && (
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 font-mono text-13 leading-[1.2] text-fg-3">
          {review.branch && (
            <span className={metaItem}>
              <Icon icon={GitBranch} size={13} />
              {review.branch}
            </span>
          )}
          <LineTotals counts={total} />
          {noCodeChanges && (
            <span className={metaItem}>
              <Icon icon={FileText} size={13} />
              {docCount} {plural(docCount, "doc")} · no code changes
            </span>
          )}
        </div>
      )}
      {linksList}
    </>
  );
}
