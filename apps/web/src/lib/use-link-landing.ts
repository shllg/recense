import type { HtmlSpanTarget, RevisionView } from "@recense/contract";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { revisionQuery } from "../api/queries.ts";
import type { ReviewSearch } from "../router.tsx";
import { fallbackNote, missingNote, originNote, resolveBlockLink } from "./link-target.ts";

export type PassageJump = Omit<HtmlSpanTarget, "kind"> & { onResult: (found: boolean) => void };
type Visit = {
  key: string;
  fallback?: string;
  missedBoth?: boolean;
  answer?: { seq: number; found: boolean };
  dismissed?: boolean;
};

export function useLinkLanding(
  reviewId: string,
  shown: RevisionView | undefined,
  newest: number,
  search: ReviewSearch,
  hash: string,
  href?: string,
) {
  const router = useRouter();
  const navigate = useNavigate({ from: "/r/$reviewId" });
  const { tab, doc, rev, quote, prefix, suffix } = search;
  // The router already checks that from is a positive integer. Its upper bound belongs to this review.
  const from = search.from !== undefined && search.from <= newest ? search.from : undefined;
  const blockId =
    hash.startsWith("block-") && (tab === "writeup" || (tab === "docs" && doc)) ? hash.slice(6) : undefined;
  const passage =
    !hash && tab === "docs" && doc !== undefined && quote !== undefined && prefix !== undefined && suffix !== undefined;
  const key = JSON.stringify([tab, doc, blockId, from, quote, prefix, suffix]);
  const [visit, setVisit] = useState<Visit>({ key });
  if (visit.key !== key) setVisit({ key });
  const seq = shown?.seq;
  const block = useMemo(
    () =>
      shown && blockId
        ? resolveBlockLink(shown, blockId, tab === "docs" ? doc : undefined, from, rev !== undefined)
        : undefined,
    [shown, blockId, tab, doc, from, rev],
  );
  const lookup = block?.kind === "lookup" ? block.revision : undefined;
  const linked = useQuery({ ...revisionQuery(reviewId, lookup ?? 0), enabled: lookup !== undefined });
  const landing = useMemo(
    () =>
      lookup && linked.data && shown && blockId
        ? resolveBlockLink(shown, blockId, tab === "docs" ? doc : undefined, lookup, false, linked.data)
        : block,
    [lookup, linked.data, shown, blockId, tab, doc, block],
  );
  const hasFrame = passage && shown?.docs.some((item) => item.path === doc && item.kind === "html");
  const jump = useMemo<PassageJump | undefined>(() => {
    if (!hasFrame || seq === undefined || visit.missedBoth) return;
    return {
      path: doc,
      quote,
      prefix,
      suffix,
      onResult: (found) => setVisit((v) => (v.key === key ? { ...v, answer: { seq, found } } : v)),
    };
  }, [hasFrame, seq, visit.missedBoth, doc, quote, prefix, suffix, key]);
  const found = hasFrame ? (visit.answer?.seq === seq ? visit.answer?.found : undefined) : false;
  const older = from !== undefined && seq !== undefined && from < seq;
  let note: string | undefined;
  let reserve: string | undefined;
  let toRevision: number | "latest" | undefined;
  let toHash: string | undefined;
  let fallback: string | undefined;
  if (landing?.kind === "fallback") {
    toRevision = landing.revision;
    fallback = landing.note;
  } else if (landing?.kind === "move") {
    toHash = `block-${landing.blockId}`;
  } else if (landing?.kind === "stay") {
    note = rev === from && visit.fallback ? visit.fallback : landing.note;
  } else if (lookup && linked.isError) {
    note = missingNote("paragraph");
  } else if (passage && shown) {
    const madeOn = older ? originNote(from) : undefined;
    const atFallback = rev === from && visit.fallback;
    if (visit.missedBoth) note = missingNote("passage");
    else if (found === undefined) reserve = atFallback || madeOn;
    else if (found) note = atFallback || madeOn;
    else if (atFallback) toRevision = "latest";
    else if (older && rev === undefined) {
      toRevision = from;
      fallback = fallbackNote("passage", shown.seq, from);
    } else note = missingNote("passage");
  }
  useEffect(() => {
    // An answer or query from a departing address must never replace the new entry.
    if (router.latestLocation.href !== href || (toRevision === undefined && toHash === undefined)) return;
    if (fallback) setVisit((v) => ({ ...v, fallback }));
    if (toRevision === "latest") setVisit((v) => ({ ...v, missedBoth: true }));
    void navigate({
      search: { ...search, rev: toRevision === "latest" ? undefined : (toRevision ?? rev) },
      hash: toHash ?? hash,
      replace: true,
    });
  }, [router, href, navigate, search, rev, hash, toRevision, toHash, fallback]);
  return {
    jump,
    note: visit.dismissed ? undefined : note,
    reserve: visit.dismissed ? undefined : reserve,
    dismiss: () => setVisit((v) => ({ ...v, dismissed: true })),
  };
}
