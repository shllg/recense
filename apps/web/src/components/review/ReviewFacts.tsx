import type { PublishLink, RelatedReview, ReviewView, RevisionView } from "@recense/contract";
import { Link } from "@tanstack/react-router";
import {
  ChevronDown,
  CircleDot,
  Code2,
  Compass,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Link2,
} from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { plural } from "../../lib/count.ts";
import { reviewLineTotals } from "../../lib/diff-totals.ts";
import { docsCount } from "../../lib/doc-view.ts";
import { itemsTagLinkProps } from "../../lib/item-query-url.ts";
import { sharedDiffFolder } from "../../lib/writeup-area.ts";
import { usesOpeningCard } from "../../lib/writeup-facts.ts";
import { LineTotals } from "../diff/LineTotals.tsx";
import type { DiffCounts } from "../diff/presentation.ts";
import { OriginBadge } from "../status/OriginBadge.tsx";
import { StateBadge, stateLabel } from "../status/StateBadge.tsx";
import { tagTouchTarget } from "../TagLinks.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Menu } from "../ui/Menu.tsx";

const linkIcon = { pr: GitPullRequest, issue: CircleDot, other: ExternalLink } as const;

/** The server validates links; the browser checks again before it makes one clickable. */
export function safeLinks(links: PublishLink[] | undefined) {
  return (links ?? []).flatMap((link) => {
    try {
      const url = new URL(link.url);
      // `host` is punycode for a non-ASCII host, so a lookalike shows as what it is.
      return url.protocol === "https:" && url.username === "" && url.password === ""
        ? [{ ...link, host: url.host, href: url.href }]
        : [];
    } catch {
      return [];
    }
  });
}

export function LinkChip({ link }: { link: ReturnType<typeof safeLinks>[number] }) {
  return (
    <a
      href={link.href}
      title={link.href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="inline-flex max-w-full items-center gap-1 rounded-sm border border-line-1 px-1.5 py-0.75 text-fg-2 no-underline hover:bg-hover hover:text-fg-1"
    >
      <Icon icon={linkIcon[link.kind ?? "other"]} size={12} />
      <span dir="auto" className="min-w-0 shrink-[0.2] truncate">
        {link.label}
      </span>
      {/* An agent writes the label, so the real host stays visible; the host gives way first. */}
      <span className="min-w-0 shrink-[3] truncate text-11 text-fg-3">{link.host}</span>
    </a>
  );
}

function RelatedReviewChip({ entry }: { entry: RelatedReview }) {
  const label = entry.role === "intent" ? "Intent review" : "Code review";
  const name = `${label}, ${stateLabel(entry.state).toLowerCase()}: ${entry.title}`;
  return (
    <Link
      to="/r/$reviewId"
      params={{ reviewId: entry.id }}
      title={name}
      aria-label={name}
      className="inline-flex max-w-full items-center gap-1 rounded-sm border border-line-1 px-1.5 py-0.75 text-fg-2 no-underline hover:bg-hover hover:text-fg-1"
    >
      <Icon icon={entry.role === "intent" ? Compass : Code2} size={12} />
      <span className="min-w-0 shrink-[0.2] truncate">{label}</span>
      <StateBadge state={entry.state} variant="inline" />
      <span dir="auto" className="min-w-0 shrink-[3] truncate text-11 text-fg-3">
        {entry.title}
      </span>
    </Link>
  );
}

function LinksMenu({ links }: { links: ReturnType<typeof safeLinks> }) {
  return (
    <Menu
      label={`Links (${links.length})`}
      align="left"
      trigger={
        <button
          type="button"
          className="inline-flex max-w-full items-center gap-1 rounded-sm border border-line-1 px-1.5 py-0.75 align-middle text-12 leading-[1.2] text-fg-2 hover:bg-hover hover:text-fg-1"
        >
          <Icon icon={Link2} size={12} />
          Links
          <span className="text-fg-3">{links.length}</span>
          <Icon icon={ChevronDown} size={12} />
        </button>
      }
      items={links.map((link) => ({
        label: link.label,
        icon: linkIcon[link.kind ?? "other"],
        title: link.href,
        asChild: true,
        children: (
          <a href={link.href} target="_blank" rel="noopener noreferrer nofollow">
            <span dir="auto" className="min-w-0 flex-1 truncate">
              {link.label}
            </span>
            {/* An agent writes the label, so the host keeps its end, the registrable domain. */}
            <span className="ml-auto min-w-0 max-w-[60%] shrink-0 truncate text-left font-sans text-12 font-normal leading-(--lh-snug) text-fg-3 [direction:rtl]">
              <bdi className="[unicode-bidi:plaintext]">{link.host}</bdi>
            </span>
          </a>
        ),
      }))}
    />
  );
}

export function RelatedReviews({ entries }: { entries: RelatedReview[] }) {
  if (!entries.length) return null;
  return (
    <ul
      aria-label="Related reviews"
      className="m-0 inline-flex min-w-0 max-w-full list-none flex-wrap items-center gap-1.5 p-0 align-middle text-12 leading-[1.2]"
    >
      {entries.map((entry) => (
        <li key={`${entry.role}:${entry.id}`} className="min-w-0 max-w-full">
          <RelatedReviewChip entry={entry} />
        </li>
      ))}
    </ul>
  );
}

export function reviewArea(revision?: RevisionView) {
  return revision && usesOpeningCard(revision.writeup)
    ? (revision.writeup.area ?? sharedDiffFolder(revision.files))
    : undefined;
}

export function ReviewFacts({
  review,
  revision,
  counts,
  details = false,
}: {
  review: ReviewView;
  revision?: RevisionView;
  counts: ReadonlyMap<string, DiffCounts>;
  details?: boolean;
}) {
  const openingCard = revision && usesOpeningCard(revision.writeup);
  const area = reviewArea(revision);
  const breadcrumb = [review.project, area].filter((item): item is string => item != null);
  const links = safeLinks(revision?.links);
  const commits =
    revision &&
    [revision.base?.slice(0, 7), revision.head === "worktree" ? "working tree" : revision.head?.slice(0, 7)]
      .filter(Boolean)
      .join(" → ");
  const total = revision ? reviewLineTotals(revision, counts) : null;
  const files = revision?.files.filter((file) => file.role === "diff").length;
  const docCount = revision && docsCount(revision);
  const rows: Record<string, ReactNode> = {
    Machine: (
      <span dir="auto" className="wrap-anywhere">
        <OriginBadge origin={review.origin} dot className="size-[7px] align-middle opacity-85" />
        {"\u00a0"}
        {review.origin.name}
      </span>
    ),
    Project:
      !details && openingCard && breadcrumb.length ? (
        <nav aria-label="Breadcrumb" className="inline">
          <ol className="m-0 inline list-none p-0">
            {breadcrumb.map((item, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: project and area have fixed positions and can share text.
              <li key={index} className="inline">
                {index > 0 && (
                  <>
                    <span aria-hidden="true">{"\u00a0›"}</span>{" "}
                  </>
                )}
                <span dir="auto" className="wrap-anywhere">
                  {item}
                </span>
              </li>
            ))}
          </ol>
        </nav>
      ) : (
        review.project && (
          <span dir="auto" className="wrap-anywhere">
            {review.project}
          </span>
        )
      ),
    Area: details && area && <span dir="auto">{area}</span>,
    Branch: review.branch && (
      <span dir="auto" className="wrap-anywhere">
        <Icon icon={GitBranch} size={13} className="inline" /> {review.branch}
      </span>
    ),
    Commits: commits && (
      <span className="whitespace-nowrap">
        <Icon icon={GitCommitHorizontal} size={13} className="inline" /> {commits}
      </span>
    ),
    Lines: total && (
      <span className="whitespace-nowrap">
        <LineTotals counts={total} />
      </span>
    ),
    Files: files !== undefined && (
      <span className="whitespace-nowrap">{files ? `${files} ${plural(files, "file")}` : "no code changes"}</span>
    ),
    Docs: !!docCount && (
      <span className="whitespace-nowrap">
        {docCount} {plural(docCount, "doc")}
      </span>
    ),
    "Related reviews": review.related.length > 0 && <RelatedReviews entries={review.related} />,
    Links:
      links.length > 0 &&
      (details ? (
        <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
          {links.map((link, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: two links may share a URL; the list never reorders.
            <li key={`${index}:${link.url}`} className="max-w-full">
              <LinkChip link={link} />
            </li>
          ))}
        </ul>
      ) : (
        <LinksMenu links={links} />
      )),
    Tags: review.tags.length > 0 && (
      <span>
        {!details && "Tags: "}
        {review.tags.map((tag, index) => (
          <Fragment key={tag.id}>
            {index > 0 && ", "}
            <Link {...itemsTagLinkProps(tag)} className={tagTouchTarget}>
              <bdi>{tag.name}</bdi>
            </Link>
          </Fragment>
        ))}
      </span>
    ),
  };
  const present = Object.entries(rows).filter(([, value]) => value);
  if (details)
    return (
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] mt-3 gap-x-4 gap-y-2 wrap-anywhere text-13">
        {present.map(([label, value]) => (
          <Fragment key={label}>
            <dt className="text-fg-3">{label}</dt>
            <dd className="m-0">{value}</dd>
          </Fragment>
        ))}
      </dl>
    );
  return (
    <section aria-label="Review facts" className="em-review-facts min-w-0 wrap-anywhere [clip-path:inset(-4px)]">
      {present.map(([label, value], index) => (
        <Fragment key={label}>
          {index > 0 && (
            <>
              <span aria-hidden="true" className="text-line-strong">
                {"\u00a0·"}
              </span>{" "}
            </>
          )}
          {value}
        </Fragment>
      ))}
    </section>
  );
}
