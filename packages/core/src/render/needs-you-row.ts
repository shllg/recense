import { hasHiddenCharacters } from "@recense/contract";
import type { MarkdownRoot } from "./markdown.ts";

type Node = MarkdownRoot | MarkdownRoot["children"][number];
const allowed = new Set(["root", "paragraph", "text", "emphasis", "strong", "delete", "inlineCode", "link"]);

function isBareAddress(link: Extract<Node, { type: "link" }>) {
  const [child] = link.children;
  if (link.title != null || link.children.length !== 1 || child?.type !== "text") return false;
  const text = child.value;
  // remark-gfm supplies these two prefixes for bare addresses.
  return (
    link.url === text ||
    (/^www\./i.test(text) && link.url === `http://${text}`) ||
    (text.includes("@") && link.url === `mailto:${text}`)
  );
}

export type NeedsYouRowReason = NonNullable<ReturnType<typeof invalidNeedsYouRow>>;

export function invalidNeedsYouRow(parsed: MarkdownRoot, source: string) {
  const nodes: Node[] = [parsed];
  const values: string[] = [];
  for (const node of nodes) {
    if (node.type === "html") return "contains raw HTML";
    if (node.type === "text" || node.type === "inlineCode") values.push(node.value);
    if ("children" in node) nodes.push(...node.children);
  }
  if (nodes.some((node) => !allowed.has(node.type) || (node.type === "link" && !isBareAddress(node))))
    return "holds Markdown other than text, emphasis, code spans and bare web addresses";
  if (hasHiddenCharacters(source) || values.some(hasHiddenCharacters)) return "contains invisible characters";
  if (!values.some((value) => value.trim() !== "")) return "has no visible text";
}
