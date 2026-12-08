import { createItemFilter, type InboxItem, type ItemQueryNode } from "@recense/contract";

export function matchesItemQuery(item: InboxItem, node?: ItemQueryNode): boolean {
  if (!node) return true;
  if ("all" in node) return node.all.every((child) => matchesItemQuery(item, child));
  if ("any" in node) return node.any.some((child) => matchesItemQuery(item, child));
  if ("not" in node) return !matchesItemQuery(item, node.not);
  if (node.field === "text") return createItemFilter(node.value)(item);

  let matches: boolean;
  switch (node.field) {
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
export function referencesTag(node: ItemQueryNode | undefined, matches: (id: string) => boolean): boolean {
  if (!node) return false;
  if ("not" in node) return referencesTag(node.not, matches);
  if ("all" in node) return node.all.some((child) => referencesTag(child, matches));
  if ("any" in node) return node.any.some((child) => referencesTag(child, matches));
  return node.field === "tag" && node.values.some(matches);
}
