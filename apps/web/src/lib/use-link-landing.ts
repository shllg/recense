import { type PassageFingerprint, ReviewLinkThreadId, type RevisionView, unpackSpan } from "@recense/contract";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { revisionQuery } from "../api/queries.ts";
import type { ReviewSearch } from "../router.tsx";
import { keepItemsOrigin } from "./item-query-url.ts";
import {
  fallbackNote,
  linkedDoc,
  missingNote,
  originNote,
  passageFallbackNote,
  resolveBlockLink,
} from "./link-target.ts";

export type PassageJump = { path: string; fingerprint: PassageFingerprint; onResult: (found: boolean) => void };
type Visit = {
  key: string;
  missedBoth?: boolean;
  missedRevision?: number;
  dismissed?: boolean;
};

const threadHashPattern = /^(?:diff-)?thread-(.+)$/;

function hasTopic(revision: RevisionView, slug: string) {
  return (
    revision.topics.some((topic) => topic.slug === slug) &&
    revision.writeup.sections.some((section) => section.topic === slug)
  );
}

function usePassageJump(
  path: string | undefined,
  span: string | undefined,
  seq: number | undefined,
  remember: (key: string, found: boolean) => void,
) {
  return useMemo(() => {
    if (!span || !path || seq === undefined) return;
    const key = JSON.stringify([seq, path, span]);
    return { key, path, fingerprint: unpackSpan(span), onResult: (found: boolean) => remember(key, found) };
  }, [path, span, seq, remember]);
}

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
  const { tab, doc, rev, span } = search;
  const from = search.from !== undefined && search.from <= newest ? search.from : undefined;
  const blockId =
    hash.startsWith("block-") && hash.length > 6 && (tab === "writeup" || (tab === "docs" && doc))
      ? hash.slice(6)
      : undefined;
  const topic = tab === "writeup" && hash.startsWith("topic-") ? hash.slice(6) : undefined;
  const passage = !hash && tab === "docs" && doc && span ? span : undefined;
  const threadId =
    from !== undefined && !(tab === "comments" && search.thread)
      ? ReviewLinkThreadId.safeParse(threadHashPattern.exec(hash)?.[1]).data
      : undefined;
  const key = JSON.stringify([tab, doc, hash, from, span]);
  const [visit, setVisit] = useState<Visit>({ key });
  if (visit.key !== key) setVisit({ key });
  const seq = shown?.seq;
  const older = from !== undefined && seq !== undefined && from < seq;
  // Only a fallback pins a passage link to its origin revision.
  const pinnedToOrigin = rev === from && from !== undefined && from < newest;
  const checkNewest = !!(blockId || topic) && pinnedToOrigin;
  const latest = useQuery({ ...revisionQuery(reviewId, newest), enabled: checkNewest });
  const path = tab === "docs" ? doc : undefined;
  const block = useMemo(
    () => (shown && blockId ? resolveBlockLink(shown, blockId, path, from, rev !== undefined) : undefined),
    [shown, blockId, path, from, rev],
  );
  const docKind = passage ? "html" : "markdown";
  const exactDoc = shown && path && (passage || blockId) ? linkedDoc(shown, path, docKind) : undefined;
  const lookup = block?.kind === "lookup" || (passage && !exactDoc && older) ? from : undefined;
  const linked = useQuery({ ...revisionQuery(reviewId, lookup ?? 0), enabled: lookup !== undefined });
  const landing = useMemo(
    () =>
      lookup && linked.data && shown && blockId
        ? resolveBlockLink(shown, blockId, path, lookup, rev !== undefined, linked.data)
        : block,
    [lookup, linked.data, shown, blockId, path, rev, block],
  );
  const newestLanding = useMemo(
    () =>
      checkNewest && latest.data && shown && blockId
        ? resolveBlockLink(latest.data, blockId, path, from, false, shown)
        : undefined,
    [checkNewest, latest.data, shown, blockId, path, from],
  );

  const spotDoc = exactDoc ?? (shown && path && linked.data ? linkedDoc(shown, path, docKind, linked.data) : undefined);
  const htmlDoc = passage ? spotDoc : undefined;
  // Answers belong to immutable revision content. Back can reuse the answer while the frame restores its position.
  const [answers, setAnswers] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const remember = useCallback((key: string, found: boolean) => {
    setAnswers((prior) => (prior.get(key) === found ? prior : new Map(prior).set(key, found)));
  }, []);
  const jump = usePassageJump(htmlDoc?.path, visit.missedBoth ? undefined : passage, seq, remember);

  let note: string | undefined;
  let reserve: string | undefined;
  let toRevision: number | "latest" | undefined;
  if (landing?.kind === "fallback") {
    toRevision = landing.revision;
  } else if (landing?.kind === "move") {
    if (older) note = originNote(from);
  } else if (landing?.kind === "stay" || landing?.kind === "missing") {
    note = newestLanding?.kind === "fallback" ? newestLanding.note : landing.note;
  } else if (lookup && linked.isError) {
    note = missingNote(passage ? "passage" : "paragraph");
  } else if (topic && shown) {
    if (hasTopic(shown, topic)) {
      if (checkNewest && latest.data && !hasTopic(latest.data, topic)) note = fallbackNote("topic", newest, from);
      else if (older) note = originNote(from);
    } else if (older && rev === undefined) toRevision = from;
    else note = missingNote("topic");
  } else if (threadId && shown) {
    if (!shown.threads.some((thread) => thread.id === threadId)) note = missingNote("thread");
    else if (older) note = originNote(from);
  } else if (passage && shown) {
    const found = jump ? answers.get(jump.key) : lookup && !linked.data ? undefined : false;
    if (visit.missedBoth) note = missingNote("passage");
    else if (pinnedToOrigin) {
      if (found === false) toRevision = "latest";
      else
        note =
          visit.missedRevision === undefined
            ? passageFallbackNote(from)
            : fallbackNote("passage", visit.missedRevision, from);
    } else if (found === false) {
      if (older && rev === undefined) toRevision = from;
      else note = missingNote("passage");
    } else if (older) {
      if (found) note = originNote(from);
      else reserve = originNote(from);
    }
  }
  useEffect(() => {
    if (toRevision === undefined || router.latestLocation.href !== href) return;
    if (toRevision === "latest") setVisit((v) => ({ ...v, missedBoth: true }));
    else if (passage && seq !== undefined)
      setVisit((v) => (v.missedRevision === seq ? v : { ...v, missedRevision: seq }));
    void navigate({
      state: keepItemsOrigin,
      search: { ...search, rev: toRevision === "latest" ? undefined : toRevision },
      hash,
      replace: true,
    });
  }, [router, href, navigate, search, hash, toRevision, passage, seq]);
  let targetHash = hash;
  if (landing?.kind === "move") targetHash = `block-${landing.blockId}`;
  else if (older && landing && landing.kind !== "stay") targetHash = "";
  return {
    threadId,
    blockLink: blockId !== undefined,
    spotDoc,
    pendingDoc: !!path && !spotDoc && lookup !== undefined && linked.isPending,
    jump,
    // Both scrolling and highlighting wait for a verified destination.
    hash: targetHash,
    note: visit.dismissed ? undefined : note,
    reserve: visit.dismissed ? undefined : reserve,
    dismiss: () => setVisit((v) => ({ ...v, dismissed: true })),
  };
}
