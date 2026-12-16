import type { ReviewView, RevisionView } from "@recense/contract";
import type { MouseEvent } from "react";
import { validateReviewSearch } from "../router.tsx";
import { docView, findDoc, readingDocs } from "./doc-view.ts";
import type { ReviewCodeFocus } from "./use-code-focus.ts";
import type { ReadingNavigation } from "./use-reading-intent.ts";
import type { ReadingTarget } from "./use-reading-target.ts";
import type { ReviewAddress } from "./use-review-address.ts";

export function followReadingLink(
  event: MouseEvent,
  {
    review,
    revision,
    address: { search, seq },
    target: { docsVisible, openDoc },
    focus: { codeMode, setCodeFocus },
    navigateReading,
  }: {
    review: ReviewView;
    revision?: RevisionView;
    address: ReviewAddress;
    target: ReadingTarget;
    focus: ReviewCodeFocus;
    navigateReading: ReadingNavigation["navigateReading"];
  },
) {
  if (
    event.defaultPrevented ||
    event.altKey ||
    (event.button !== 0 && event.button !== 1) ||
    (event.type === "auxclick" && event.button !== 1)
  )
    return;
  const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!(link instanceof HTMLAnchorElement) || link.hasAttribute("download") || (link.target && link.target !== "_self"))
    return;
  const url = new URL(link.href);
  if (url.origin !== window.location.origin || url.pathname !== `/r/${encodeURIComponent(review.id)}`) return;
  // A copied spot link carries its own revision and router-encoded passage.
  if (url.searchParams.has("from") || url.searchParams.has("span")) return;
  const next = validateReviewSearch(Object.fromEntries(url.searchParams));
  const modified = event.button === 1 || event.metaKey || event.ctrlKey || event.shiftKey;
  if (modified && next.tab !== "docs") return;
  event.preventDefault();
  const destination = {
    ...next,
    view: docView(findDoc(revision ? readingDocs(revision) : [], next.doc, next.view), next.view ?? search.view),
    rev: next.tab === "docs" ? seq : (next.rev ?? search.rev),
  };
  if (modified) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(destination)) if (value !== undefined) params.set(key, String(value));
    window.open(`${url.pathname}?${params}${url.hash}`, "_blank", "noopener");
  } else {
    if (codeMode === "sheet") setCodeFocus(undefined);
    navigateReading(
      destination,
      url.hash.slice(1),
      docsVisible && next.tab === "docs" && next.doc === openDoc?.path && destination.view === search.view,
    );
  }
}
