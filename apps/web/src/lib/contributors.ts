import type { Contributor, ThreadView } from "@recense/contract";
import { isUnsentComment } from "./comments.ts";
import { plural } from "./count.ts";

export function contributorKey({ name, label }: Contributor) {
  return JSON.stringify([name, label]);
}

export function contributorOnly(thread: ThreadView) {
  return thread.comments.length > 0 && thread.comments.every((comment) => comment.author === "contributor");
}

export function dismissed(thread: ThreadView) {
  return thread.state === "resolved" && contributorOnly(thread);
}

/** Keep the original objects for unchanged threads, including an explicitly linked one. */
export function visibleThreads(threads: ThreadView[], hidden: ReadonlySet<string>, linked?: string) {
  const visible: ThreadView[] = [];
  const dismissedThreads: ThreadView[] = [];
  for (const thread of threads) {
    const destination = dismissed(thread) ? dismissedThreads : visible;
    if (!hidden.size || thread.id === linked) {
      destination.push(thread);
      continue;
    }
    const comments = thread.comments.filter(
      ({ contributor }) => !contributor || !hidden.has(contributorKey(contributor)),
    );
    if (comments.length === thread.comments.length) destination.push(thread);
    else if (comments.length) destination.push({ ...thread, comments });
  }
  return { visible, dismissedThreads };
}

export type OpinionCount = { count: number; contributors: number };

export function opinionLabel({ count, contributors }: OpinionCount) {
  return `${count} from ${contributors === 1 ? "a" : contributors} ${plural(contributors, "contributor")}`;
}

/** The filter manages individual comments, including ones in replied and dismissed threads. */
export function contributorRows(threads: ThreadView[], hidden: ReadonlySet<string>) {
  const rows = new Map<string, { contributor: Contributor; count: number; hidden: boolean; canDelete: boolean }>();
  let total = 0;
  let hiddenCount = 0;
  for (const thread of threads) {
    for (const { contributor, pick } of thread.comments) {
      if (!contributor) continue;
      const key = contributorKey(contributor);
      const row = rows.get(key) ?? { contributor, count: 0, hidden: hidden.has(key), canDelete: false };
      row.count++;
      if (!pick?.followed) row.canDelete = true;
      rows.set(key, row);
      total++;
      if (row.hidden) hiddenCount++;
    }
  }
  return { rows, total, hiddenCount };
}

export interface ThreadCounts {
  unsent: number;
  open: number;
  all: number;
  opinions?: OpinionCount;
}

/** Surface counts are by thread. A reply moves the thread into the regular counts. */
export function threadCounts(threads: ThreadView[]): ThreadCounts {
  const counts: ThreadCounts = { unsent: 0, open: 0, all: 0 };
  const contributors = new Set<string>();
  let count = 0;
  for (const thread of threads) {
    if (contributorOnly(thread)) {
      if (thread.state === "resolved") continue;
      count++;
      for (const { contributor } of thread.comments) if (contributor) contributors.add(contributorKey(contributor));
      continue;
    }
    counts.all++;
    const unsent = thread.comments.some(isUnsentComment);
    if (unsent && thread.placement.status === "placed") counts.unsent++;
    if (thread.state !== "resolved" || unsent) counts.open++;
  }
  if (count) counts.opinions = { count, contributors: contributors.size };
  return counts;
}

export function countsByPlace(threads: ThreadView[], place: (thread: ThreadView) => string | null | undefined) {
  const groups = new Map<string, ThreadView[]>();
  for (const thread of threads) {
    const key = place(thread);
    if (!key) continue;
    const group = groups.get(key);
    if (group) group.push(thread);
    else groups.set(key, [thread]);
  }
  const counts = new Map<string, ThreadCounts>();
  for (const [key, group] of groups) counts.set(key, threadCounts(group));
  return counts;
}
