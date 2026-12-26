import { type Contributor, LIMITS, type RevisionView, type ThreadView, z } from "@recense/contract";
import { createContext, use, useEffect, useMemo, useRef, useState } from "react";
import { contributorKey, visibleThreads } from "./contributors.ts";

export const hiddenContributorsKey = "recense.hidden-contributors.v1";
// Keep room for every contributor on one item, evicting older items first.
const limit = LIMITS.itemContributorComments;
const saved = z.array(z.tuple([z.uuid(), z.string().max(512)])).max(limit);

function read() {
  try {
    const raw = localStorage.getItem(hiddenContributorsKey);
    if (raw && raw.length <= 1_200_000) return saved.parse(JSON.parse(raw));
  } catch {
    // Storage can be unavailable or malformed.
  }
  return [];
}

export const ContributorFilter = createContext<{
  threads: RevisionView["threads"];
  dismissedThreads: RevisionView["threads"];
  originals: ReadonlyMap<string, ThreadView>;
  currentThreadsById?: ReadonlyMap<string, ThreadView>;
  hidden: ReadonlySet<string>;
  toggle: (contributor: Contributor) => void;
} | null>(null);

export function useThreadForActions(thread: ThreadView) {
  return use(ContributorFilter)?.originals.get(thread.id) ?? thread;
}

export function useHiddenContributors(reviewId: string) {
  // ReviewArrival remounts this subtree for each review.
  const [hidden, setHidden] = useState(
    () =>
      new Set(
        read()
          .filter(([id]) => id === reviewId)
          .map(([, key]) => key),
      ),
  );
  const toggle = (contributor: Contributor) => {
    const key = contributorKey(contributor);
    setHidden((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };
  const initial = useRef(hidden);
  useEffect(() => {
    if (hidden === initial.current) return;
    const entries = read().filter(([id]) => id !== reviewId);
    for (const value of hidden) entries.push([reviewId, value]);
    try {
      localStorage.setItem(hiddenContributorsKey, JSON.stringify(entries.slice(-limit)));
    } catch {
      // Filtering still works for the open review.
    }
  }, [reviewId, hidden]);
  return { hidden, toggle };
}

export function useContributorFilter(reviewId: string, view: RevisionView | undefined, linked?: string) {
  const { hidden, toggle } = useHiddenContributors(reviewId);
  // Stable thread arrays keep reader ranges and frame highlights intact across unrelated renders.
  const threads = view?.threads;
  const originals = useMemo(() => threads && new Map(threads.map((thread) => [thread.id, thread])), [threads]);
  const result = useMemo(() => threads && visibleThreads(threads, hidden, linked), [threads, hidden, linked]);
  return {
    revision: useMemo(() => view && result && { ...view, threads: result.visible }, [view, result]),
    filter:
      threads && originals && result
        ? { threads, hidden, toggle, dismissedThreads: result.dismissedThreads, originals }
        : null,
  };
}
