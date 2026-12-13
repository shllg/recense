import { createItemFilter, type InboxItem, type ItemQueryNode } from "@recense/contract";

export function matchesItemQuery(item: InboxItem, node?: ItemQueryNode, now = Date.now()): boolean {
  if (!node) return true;
  if ("all" in node) return node.all.every((child) => matchesItemQuery(item, child, now));
  if ("any" in node) return node.any.some((child) => matchesItemQuery(item, child, now));
  if ("not" in node) return !matchesItemQuery(item, node.not, now);
  if (node.field === "text") return createItemFilter(node.value)(item);

  let matches: boolean;
  switch (node.field) {
    case "state":
      matches = node.values.includes(item.state);
      break;
    case "snoozed":
      matches =
        item.state === "open" && item.snoozed && (item.snoozedUntil === null || Date.parse(item.snoozedUntil) > now);
      break;
    case "pinned":
      matches = item.pinnedAt !== null;
      break;
    case "branch":
      matches = item.branch !== null && node.values.includes(item.branch);
      break;
    case "repository":
      matches = item.repo !== null && node.values.includes(item.repo);
      break;
    case "created":
    case "updated": {
      // Built-in views use inbox rows, which carry only the update time.
      const time = Date.parse(item.updatedAt);
      if ("days" in node) {
        const cutoff = now - node.days * 86_400_000;
        return node.op === "inLast" ? time > cutoff : time <= cutoff;
      }
      const at = Date.parse(node.at);
      return node.op === "before" ? time < at : time >= at;
    }
    case "waiting":
      matches = item.agentWaiting;
      break;
    case "kind":
      matches = node.values.includes(item.kind);
      break;
    case "tag":
      matches = item.tags.some((tag) => node.values.includes(tag.id));
      break;
    case "machine":
      matches = node.values.includes(item.origin.id);
      break;
    case "group":
      matches = item.groupId !== null && node.values.includes(item.groupId);
      break;
    case "project":
      matches = item.project !== null && node.values.includes(item.project);
      break;
  }
  return node.op === "is" ? matches : !matches;
}

/** A tag under a negation still has to exist for the definition to run. */
export function findReferencedTag(
  node: ItemQueryNode | undefined,
  matches: (id: string) => boolean,
): string | undefined {
  if (!node) return;
  if ("not" in node) return findReferencedTag(node.not, matches);
  if ("all" in node || "any" in node) {
    for (const child of "all" in node ? node.all : node.any) {
      const match = findReferencedTag(child, matches);
      if (match) return match;
    }
  } else if (node.field === "tag") {
    return node.values.find(matches);
  }
}

export function referencesTag(node: ItemQueryNode | undefined, matches: (id: string) => boolean): boolean {
  return findReferencedTag(node, matches) !== undefined;
}

/** Replace the deleted value within its chip, preserving nested groups and negation. */
export function replaceTag(node: ItemQueryNode, deleted: string, replacement: string): ItemQueryNode {
  if ("not" in node) return { not: replaceTag(node.not, deleted, replacement) };
  if ("all" in node) return { all: node.all.map((child) => replaceTag(child, deleted, replacement)) };
  if ("any" in node) return { any: node.any.map((child) => replaceTag(child, deleted, replacement)) };
  if (node.field !== "tag") return node;
  return { ...node, values: [...new Set(node.values.map((id) => (id === deleted ? replacement : id)))] };
}
