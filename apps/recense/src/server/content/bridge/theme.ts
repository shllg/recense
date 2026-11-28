import { changeThemeMode } from "./changes.ts";
import { checkDiagramModes } from "./diagrams.ts";
import { descriptor, documentElement, documentValue, dom, elementCall, write } from "./dom.ts";

let themeSheet: CSSStyleSheet | undefined;
export function theme(data: Record<string, unknown>) {
  if (data.mode !== "dark" && data.mode !== "light") return;
  const key = (value: unknown) =>
    typeof value === "string" && value.length <= 40 && /^[a-z0-9]+(?:-[a-z0-9]+)*$(?![\s\S])/.test(value);
  const number = "(?:0|[1-9][0-9]{0,2})(?:\\.[0-9]{0,5}[1-9])?";
  const oklch = new RegExp(`^oklch\\(${number} ${number} ${number}(?: / ${number})?\\)$(?![\\s\\S])`);
  const color = (value: unknown) =>
    typeof value === "string" && (/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$(?![\s\S])/.test(value) || oklch.test(value));
  const entries = [];
  for (const [values, tokens] of [
    [data.scales, false],
    [data.tokens, true],
  ]) {
    if (!values || typeof values !== "object" || Array.isArray(values)) return;
    const own = Object.entries(values as Record<string, unknown>);
    if (own.length > 256 || own.some(([name, value]) => !key(name) || !(color(value) || (tokens && key(value)))))
      return;
    entries.push(...(own as [string, string][]));
  }
  const root = documentElement();
  if (!root) return;
  elementCall("setAttribute", root, "data-theme", data.mode);
  if (typeof CSSStyleSheet !== "undefined" && descriptor(window.Document.prototype, "adoptedStyleSheets")) {
    try {
      if (!themeSheet) {
        const sheet = new CSSStyleSheet();
        write(window.Document.prototype, "adoptedStyleSheets", document, [
          ...documentValue("adoptedStyleSheets"),
          sheet,
        ]);
        themeSheet = sheet;
      }
      const css = entries.map(([name, value]) => `--${name}:${color(value) ? value : `var(--${value})`};`).join("");
      dom(
        window.CSSStyleSheet.prototype,
        "replaceSync",
        themeSheet,
        css ? `@layer recense{:root:root:root{${css}}}` : "",
      );
    } catch {
      /* The mode still applies without constructed stylesheet support. */
    }
  }
  changeThemeMode(data.mode);
  checkDiagramModes();
}
