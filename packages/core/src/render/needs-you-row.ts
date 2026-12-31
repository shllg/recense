import { hasHiddenCharacters } from "@recense/contract";
import { type HtmlRoot, visitElements } from "./blocks.ts";
import type { MarkdownRoot } from "./markdown.ts";

const allowed = new Set([
  "root",
  "paragraph",
  "heading",
  "blockquote",
  "list",
  "listItem",
  "text",
  "emphasis",
  "strong",
  "delete",
  "inlineCode",
  "break",
  "link",
]);

export type NeedsYouRowReason = NonNullable<ReturnType<typeof invalidNeedsYouRow>>;

export function invalidNeedsYouRow(parsed: MarkdownRoot, source: string, rendered: HtmlRoot) {
  type Node = MarkdownRoot | MarkdownRoot["children"][number];
  const nodes: Node[] = [parsed];
  const values = [source];
  for (const node of nodes) {
    if (node.type === "html") return "contains raw HTML";
    if (node.type === "text" || node.type === "inlineCode") values.push(node.value);
    if (node.type === "link") values.push(node.url);
    if ("children" in node) nodes.push(...node.children);
  }
  if (nodes.some((node) => !allowed.has(node.type)))
    return "holds Markdown other than text, emphasis, code spans, lists and links";
  if (values.some(hasHiddenCharacters)) return "contains invisible characters";
  const hasText = (node: Node): boolean =>
    node.type === "text" || node.type === "inlineCode"
      ? node.value.trim() !== ""
      : "children" in node && node.children.some(hasText);
  if (!hasText(parsed)) return "has no visible text";

  let droppedTarget = false;
  visitElements(rendered, (element) => {
    if (element.tagName === "a" && !element.properties.href) droppedTarget = true;
  });
  if (droppedTarget || nodes.some((node) => node.type === "link" && (node.title != null || !hasText(node))))
    return "has a link with a title, without text or with a target recense does not open";
}
