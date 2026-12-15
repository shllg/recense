import { isThemeColor } from "@recense/contract/rules";
import { changeThemeMode } from "./changes.ts";
import { checkDiagramModes } from "./diagrams.ts";
import { descriptor, documentElement, documentValue, dom, elementCall, write } from "./dom.ts";
import type { ParentMessage } from "./messages.ts";

let themeSheet: CSSStyleSheet | undefined;
export function theme(data: ParentMessage<"recense:theme">) {
  const entries = [...Object.entries(data.scales), ...Object.entries(data.tokens)];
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
      const css = entries
        .map(([name, value]) => `--${name}:${isThemeColor(value) ? value : `var(--${value})`};`)
        .join("");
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
