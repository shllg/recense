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
