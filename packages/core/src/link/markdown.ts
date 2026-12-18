import type { RenderedBlock } from "@recense/contract";
import { fromHtml } from "hast-util-from-html";
import type { HtmlElement, HtmlNode } from "../render/blocks.ts";

function backticks(value: string, minimum: number) {
  let length = minimum;
  for (const match of value.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  return "`".repeat(length);
}

export function inlineCode(value: string) {
  const fence = backticks(value, 1);
  const pad = /^`|`$/.test(value) || (/^ .* $/s.test(value) && value.trim()) ? " " : "";
  return fence + pad + value + pad + fence;
}

export function codeFence(code: string, language = "") {
  const fence = backticks(code, 3);
  return `${fence}${language}\n${code}${code.endsWith("\n") ? "" : "\n"}${fence}`;
}

function escapeBlockMarkers(text: string) {
  return text
    .replace(/^( {0,3})~(?=~~)/gm, "$1\\~")
    .replace(/^( {0,3})([-*_])(?=(?:[ \t]*\2){2,}[ \t]*$)/gm, "$1\\$2")
    .replace(/^([ \t]*)(#{1,6}(?=[ \t]|$)|[-+](?=[ \t]|$)|=+(?=[ \t]*$)|-+(?=[ \t]*$)|\|)/gm, "$1\\$2")
    .replace(/^([ \t]*\d{1,9})([.)])(?=[ \t]|$)/gm, "$1\\$2");
}

export function literal(text: string) {
  return escapeBlockMarkers(text.replace(/[\\`*_[\]<>~]/g, "\\$&"));
}

function elements(node: HtmlElement) {
  return node.children.filter((child): child is HtmlElement => child.type === "element");
}

function firstContent(node: HtmlElement) {
  return node.children.find((child) => child.type !== "text" || child.value.trim() !== "");
}

function textOf(node: HtmlNode): string {
  const pending = [node];
  const parts: string[] = [];
  while (pending.length) {
    const next = pending.pop();
    if (next?.type === "text") parts.push(next.value);
    else if (next && "children" in next) {
      for (let i = next.children.length - 1; i >= 0; i--) {
        const child = next.children[i];
        if (child) pending.push(child);
      }
    }
  }
  return parts.join("");
}

function render(node: HtmlNode, depth: number, block: RenderedBlock, inDel = false): string {
  if (node.type === "text") return literal(node.value);
  if (!("children" in node)) return "";
  if (depth >= 64) return literal(textOf(node));
  const insideDel = inDel || (node.type === "element" && node.tagName === "del");
  const child = (n: HtmlNode) => render(n, depth + 1, block, insideDel);
  const children = () => {
    const rendered = node.children.map(child);
    if (rendered.length < 2 || (node.type === "element" && node.tagName === "p")) return rendered.join("");
    // Headings and tight list items can join inline nodes without a paragraph.
    // Guard the join itself so tilde lines inside a sibling pre stay verbatim.
    const parts = rendered.filter(Boolean);
    for (const [i, part] of parts.entries()) {
      if (part.endsWith("~~") && parts[i + 1]?.startsWith("~~")) parts[i] = part.replace(/(\n {0,3})~~$/, "$1\\~~");
    }
    return parts.join("");
  };
  if (node.type === "root") return children();
  const tag = node.tagName;
  if (/^h[1-6]$/.test(tag)) return `${"#".repeat(Number(tag[1]))} ${children()}`;
  switch (tag) {
    case "p":
      // Adjacent inline nodes can contribute different parts of the same marker.
      return `\n\n${escapeBlockMarkers(children())}\n\n`;
    case "strong":
    case "b":
      return `**${children()}**`;
    case "em":
    case "i":
      return `*${children()}*`;
    case "del": {
      const content = children();
      return inDel || !content ? content : `~~${content}~~`;
    }
    case "br":
      return "  \n";
    case "hr":
      return "---";
    case "blockquote":
      return children()
        .trim()
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    case "img":
      return `[${literal(String(node.properties.alt ?? ""))}]`;
    case "a": {
      const href = String(node.properties.href ?? "");
      let url: URL;
      try {
        url = new URL(href);
      } catch {
        return children();
      }
      return /^(?:https?:\/\/|mailto:)/i.test(href)
        ? `[${children()}](${url.href.replace(/[()<>\\]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)})`
        : children();
    }
    case "pre": {
      const code = elements(node).find((n) => n.tagName === "code");
      const classes = [code?.properties.className, node.properties.className].flat();
      const language = classes.find((c) => /^language-[\w.+#-]+$/.test(String(c)));
      return codeFence(block.kind === "code" ? block.text : textOf(node), String(language ?? "").slice(9));
    }
    case "code": {
      const value = textOf(node).replace(/\r\n|[\r\n]/g, " ");
      return inlineCode(value);
    }
    case "ul":
    case "ol": {
      let number = Number(node.properties.start ?? 1);
      return (
        "\n" +
        elements(node)
          .filter((n) => n.tagName === "li")
          .map((item) => {
            const marker = tag === "ol" ? `${number++}. ` : "- ";
            const first = firstContent(item);
            const input = first?.type === "element" && first.tagName === "p" ? firstContent(first) : first;
            const task = input?.type === "element" && input.tagName === "input" && input.properties.type === "checkbox";
            const check = task ? (input.properties.checked ? "[x] " : "[ ] ") : "";
            const lines = child(item).trim().split("\n");
            return marker + check + lines.join(`\n${" ".repeat(marker.length)}`);
          })
          .join("\n") +
        "\n"
      );
    }
    case "li":
      return children();
    case "table": {
      const rows = elements(node).flatMap((n) =>
        n.tagName === "tr" ? [n] : elements(n).filter((row) => row.tagName === "tr"),
      );
      const cells = rows.map((row) =>
        elements(row).map((cell) =>
          child(cell)
            .trim()
            .replace(/\\[\s\S]|\|/g, (match) => (match === "|" ? "\\|" : match))
            .split("\n")
            .map((line) => line.trim())
            .join(" "),
        ),
      );
      if (!cells[0]) return "";
      cells.splice(
        1,
        0,
        cells[0].map(() => "---"),
      );
      return cells.map((row) => `| ${row.join(" | ")} |`).join("\n");
    }
    case "td":
    case "th":
      return children();
    default:
      return literal(textOf(node));
  }
}

export function blocksToMarkdown(blocks: RenderedBlock[]): string {
  return blocks
    .map((block) => {
      if (block.source !== undefined && (block.kind === "diagram" || block.kind === "chart"))
        return codeFence(block.source, block.kind === "diagram" ? "mermaid" : "chart");
      try {
        return render(fromHtml(block.html, { fragment: true }), 0, block).trim();
      } catch (error) {
        // The HTML fragment parser can exhaust its stack before the bounded writer runs.
        if (!(error instanceof RangeError)) throw error;
        return literal(block.text);
      }
    })
    .join("\n\n");
}
