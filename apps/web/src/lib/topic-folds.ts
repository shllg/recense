import type { RevisionView, ViewedTopic } from "@recense/contract";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { createContext, use, useEffect, useMemo, useState } from "react";
import { useViewedChanges } from "../api/mutations.ts";
import { useReadOnlyReview } from "./read-only-review.ts";
import { type ViewedChange, viewedState } from "./viewed-state.ts";

type Fold = { collapsed: boolean; action?: number };
export const TopicProgress = createContext<{
  marks: ReadonlyMap<string, ViewedTopic>;
  defaults: Map<string, Fold>;
  toggle: (slug: string, viewed: boolean) => void;
} | null>(null);

/** Snapshot the server defaults once per revision. Only a local action supersedes a manual fold. */
export function useTopicFoldDefaults(reviewId: string, revision: RevisionView | undefined) {
  const changes = useViewedChanges(reviewId);
  const store = viewedState(useQueryClient());
  const fresh = () => {
    const confirmed = new Map<string, Fold>();
    if (revision) {
      const actions = store.topicActions(reviewId, revision.seq);
      // Unmarked topics also need their last action to supersede older manual choices.
      for (const [slug, action] of actions ?? []) confirmed.set(slug, { collapsed: false, action });
      for (const mark of revision.viewedTopics)
        confirmed.set(mark.slug, { collapsed: mark.viewed === "viewed", action: actions?.get(mark.slug) });
    }
    return { reviewId, seq: revision?.seq, changes, confirmed };
  };
  const [state, setState] = useState(fresh);
  if (state.reviewId !== reviewId || state.seq !== revision?.seq) setState(fresh());
  else if (state.changes !== changes) {
    // Successful writes leave the overlay after a confirming fetch. Remember their folds.
    const active = new Set(changes.map((change) => change.id));
    const confirmed = new Map(state.confirmed);
    for (const change of state.changes) if (!active.has(change.id)) applyFold(confirmed, change, state.seq);
    setState({ ...state, changes, confirmed });
  }
  return useMemo(() => {
    const result = new Map(state.confirmed);
    for (const change of state.changes) applyFold(result, change, state.seq);
    return result;
  }, [state]);
}

function applyFold(folds: Map<string, Fold>, change: ViewedChange, seq?: number) {
  if (change.body.revision !== seq || change.status === "error") return;
  for (const slug of change.topics) folds.set(slug, { collapsed: change.body.viewed, action: change.id });
}

type Choices = { review: string; seq: number; topics: Map<string, Fold> };
const kept = new WeakMap<QueryClient, Map<string, Choices>>();

export function useTopicFolds(reviewId: string, revision: RevisionView) {
  const readOnly = useReadOnlyReview();
  const client = useQueryClient();
  const progress = use(TopicProgress);
  const fresh = (): Choices => ({ review: reviewId, seq: revision.seq, topics: new Map() });
  const [state, setState] = useState(() => kept.get(client)?.get(reviewId) ?? fresh());
  useEffect(() => {
    if (readOnly) return;
    const reviews = kept.get(client) ?? new Map<string, Choices>();
    reviews.set(state.review, state);
    kept.set(client, reviews);
  }, [readOnly, client, state]);
  if (state.seq !== revision.seq || state.review !== reviewId) setState(fresh());
  const defaults = progress?.defaults;
  const collapsed = useMemo(() => {
    const result = new Set<string>();
    if (defaults) {
      for (const [slug, fold] of defaults) if (fold.collapsed) result.add(slug);
    } else {
      for (const mark of revision.viewedTopics) if (mark.viewed === "viewed") result.add(mark.slug);
    }
    for (const [slug, choice] of state.topics)
      if (defaults?.get(slug)?.action === choice.action) {
        if (choice.collapsed) result.add(slug);
        else result.delete(slug);
      }
    return result;
  }, [defaults, revision.viewedTopics, state.topics]);
  const change = (slug: string, collapsed: boolean) =>
    setState((prior) => ({
      ...prior,
      topics: new Map(prior.topics).set(slug, { action: defaults?.get(slug)?.action, collapsed }),
    }));
  return [collapsed, change] as const;
}
