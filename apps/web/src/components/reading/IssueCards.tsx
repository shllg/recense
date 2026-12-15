import { type IssueRef, type IssueState, RepoUrl } from "@recense/contract";
import type { RefObject } from "react";
import { createPortal } from "react-dom";
import { type HoverTarget, useHoverCard } from "../../lib/use-hover-card.ts";

// Blocks stored before the rename carry `data-emend-issue`; it keeps working.
const ISSUE = "a:is([data-recense-issue], [data-emend-issue])";
const STATE_WORDS: Record<IssueState, string> = { open: "Open", closed: "Closed", merged: "Merged" };

const issueUrl = (repoUrl: string, number: number) => String(new URL(`${repoUrl}/issues/${number}`));

type Scope = "blocks" | "comments";

/** Only an anchor the server made from a number it has a title for gets a card. */
function issueAt(
  target: EventTarget | null,
  root: HTMLElement,
  repoUrl: string,
  refs: Map<number, IssueRef>,
  scope: Scope,
): HoverTarget | undefined {
  if (!(target instanceof Element)) return;
  const element = target.closest<HTMLElement>(ISSUE);
  if (!element || !root.contains(element)) return;
  const container = element.closest(scope === "blocks" ? "[data-block-id]" : "[data-thread-card] .em-comment-html");
  if (!container || !root.contains(container) || (scope === "blocks" && element.closest("[data-thread-card]"))) return;
  const value = element.dataset.recenseIssue ?? element.dataset.emendIssue;
  if (!value || !/^[1-9]\d{0,6}$/.test(value)) return;
  const number = Number(value);
  if (!refs.has(number)) return;
  if (element.getAttribute("href") !== issueUrl(repoUrl, number)) return;
  // Keep a thread's issue card inside the enclosing sheet's focus and pointer boundary.
  const portalContainer = scope === "comments" ? root.closest('[role="dialog"]') : null;
  return { element, key: number, portalContainer };
}

type IssueCardsProps = {
  root: RefObject<HTMLElement | null>;
  scope: Scope;
  repoUrl?: string | null;
  refs?: IssueRef[];
};

export function IssueCards({ root, repoUrl, refs, scope }: IssueCardsProps) {
  const parsed = RepoUrl.safeParse(repoUrl);
  return refs?.length && parsed.success ? <Cards root={root} repoUrl={parsed.data} refs={refs} scope={scope} /> : null;
}

function Cards({ root, repoUrl, refs, scope }: IssueCardsProps & { repoUrl: string; refs: IssueRef[] }) {
  const byNumber = new Map(refs.map((ref) => [ref.number, ref]));
  const { id, card, link, open } = useHoverCard({
    root,
    find: (target) => (root.current ? issueAt(target, root.current, repoUrl, byNumber, scope) : undefined),
    selector: ISSUE,
    mode: "link",
    enabled: true,
  });
  const issue = open && byNumber.get(open.key);
  if (!issue) return null;
  return createPortal(
    <div ref={card} id={id} className="em-term-card" role="dialog" aria-labelledby={`${id}-number ${id}-title`}>
      <div>
        <strong id={`${id}-number`}>#{issue.number}</strong>{" "}
        <span className="em-issue-state">{STATE_WORDS[issue.state]}</span>
      </div>
      <p id={`${id}-title`} dir="auto">
        {issue.title}
      </p>
      <a
        ref={link}
        href={issueUrl(repoUrl, issue.number)}
        target="_blank"
        rel="noopener noreferrer nofollow"
        dir="auto"
      >
        View on {new URL(repoUrl).host}
      </a>
    </div>,
    open.portalContainer ?? document.body,
  );
}
