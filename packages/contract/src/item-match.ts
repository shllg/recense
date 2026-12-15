import { createItemFilter } from "./fuzzy-match.ts";
import type { ItemQueryNode } from "./items.ts";
import type { InboxItem } from "./views.ts";

/** The item fields read by a view definition. Times are epoch milliseconds. */
export interface ItemFacts
  extends Pick<InboxItem, "title" | "origin" | "branch" | "project" | "repo" | "state" | "kind" | "groupId"> {
  pinned: boolean;
  waiting: boolean;
  tags: ReadonlySet<string>;
  /** Older inbox rows have no creation time and match no creation-time condition. */
  createdAt: number | null;
  updatedAt: number;
  snoozed: boolean;
  snoozedUntil: number | null;
}

type Matches = (item: ItemFacts, now: number) => boolean;
export interface CompiledItemQuery {
  matches: Matches;
  refs: { tag: Set<string>; group: Set<string>; machine: Set<string> };
  windows: { time: "createdAt" | "updatedAt"; duration: number }[];
  usesSnooze: boolean;
  usesWaiting: boolean;
}

export function compileItemQuery(where?: ItemQueryNode): CompiledItemQuery {
  const refs = { tag: new Set<string>(), group: new Set<string>(), machine: new Set<string>() };
  const windows: CompiledItemQuery["windows"] = [];
  let usesSnooze = false;
  let usesWaiting = false;

  function compile(node: ItemQueryNode): Matches {
    if ("all" in node) {
      const children = node.all.map(compile);
      return (item, now) => children.every((matches) => matches(item, now));
    }
    if ("any" in node) {
      const children = node.any.map(compile);
      return (item, now) => children.some((matches) => matches(item, now));
    }
    if ("not" in node) {
      const child = compile(node.not);
      return (item, now) => !child(item, now);
    }
    if (node.field === "text") return createItemFilter(node.value);
    if (node.field === "created" || node.field === "updated") {
      const time = node.field === "created" ? "createdAt" : "updatedAt";
      if ("days" in node) {
        const duration = node.days * 86_400_000;
        windows.push({ time, duration });
        return (item, now) => {
          const value = item[time];
          const cutoff = now - duration;
          return value !== null && (node.op === "inLast" ? value > cutoff : value <= cutoff);
        };
      }
      const at = Date.parse(node.at);
      return (item) => {
        const value = item[time];
        return value !== null && (node.op === "before" ? value < at : value >= at);
      };
    }

    const field = node.field;
    const is = node.op === "is";
    if (field === "snoozed") {
      usesSnooze = true;
      return (item, now) =>
        (item.state === "open" && item.snoozed && (item.snoozedUntil === null || item.snoozedUntil > now)) === is;
    }
    if (field === "waiting") {
      usesWaiting = true;
      return (item) => item.waiting === is;
    }
    if (field === "pinned") return (item) => item.pinned === is;
    if (field === "tag" || field === "group" || field === "machine") {
      for (const id of node.values) refs[field].add(id);
    }
    if (field === "tag") return (item) => node.values.some((id) => item.tags.has(id)) === is;
    const values = new Set<string | null>(node.values);
    if (field === "machine") return (item) => values.has(item.origin.id) === is;
    const key = field === "group" ? "groupId" : field === "repository" ? "repo" : field;
    return (item) => values.has(item[key]) === is;
  }

  const matches = where ? compile(where) : () => true;
  return { matches, refs, windows, usesSnooze, usesWaiting };
}

export function inboxItemFacts(item: InboxItem): ItemFacts {
  return {
    ...item,
    pinned: item.pinnedAt !== null,
    waiting: item.agentWaiting,
    tags: new Set(item.tags.map(({ id }) => id)),
    createdAt: item.createdAt === null ? null : Date.parse(item.createdAt),
    updatedAt: Date.parse(item.updatedAt),
    snoozedUntil: item.snoozedUntil === null ? null : Date.parse(item.snoozedUntil),
  };
}

export function inboxItemMatcher(where?: ItemQueryNode): (item: InboxItem, now: number) => boolean {
  const { matches } = compileItemQuery(where);
  return (item, now) => matches(inboxItemFacts(item), now);
}
