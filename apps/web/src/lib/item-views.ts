import type { ItemQueryNode } from "@recense/contract";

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
