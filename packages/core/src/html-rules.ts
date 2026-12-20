export const HTML_NESTING_LIMIT = 512;
export const omittedHtmlTags: ReadonlySet<string> = new Set(["script", "style", "template", "noscript"]);
// Only for HTML elements. Even an empty srcdoc overrides an iframe's src.
export function pdfEmbedAttribute(name: string, hasSrcdoc: boolean) {
  if (name === "object") return "data";
  if (name === "embed" || (name === "iframe" && !hasSrcdoc)) return "src";
}
export const HTML_PART_TAGS: readonly string[] = [
  "address",
  "article",
  "aside",
  "blockquote",
  "caption",
  "dd",
  "details",
  "dialog",
  "div",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hgroup",
  "legend",
  "li",
  "main",
  "nav",
  "p",
  "pre",
  "section",
  "summary",
  "td",
  "th",
];
