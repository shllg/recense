import { createHighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

import { syntaxTheme } from "./syntax-theme.ts";

async function rubyGrammar() {
  const { default: grammars } = await import("shiki/langs/ruby.mjs");
  const ruby = grammars.find((grammar) => grammar.name === "ruby");
  if (!ruby) throw new Error("Missing Ruby grammar");
  // The distribution also exports grammars for Ruby heredocs. Register only the embeds we already load.
  const embeds = ["html", "sql", "css", "javascript", "shellscript", "yaml"];
  return { ...ruby, embeddedLangs: ruby.embeddedLangs?.filter((lang) => embeds.includes(lang)) };
}

async function createHighlighter() {
  // Explicit imports keep the server bundle to these grammars and the JavaScript engine.
  return createHighlighterCore({
    engine: createJavaScriptRegexEngine(),
    themes: [syntaxTheme],
    langs: [
      import("shiki/langs/ts.mjs"),
      import("shiki/langs/tsx.mjs"),
      import("shiki/langs/js.mjs"),
      import("shiki/langs/jsx.mjs"),
      import("shiki/langs/json.mjs"),
      import("shiki/langs/css.mjs"),
      import("shiki/langs/html.mjs"),
      import("shiki/langs/md.mjs"),
      import("shiki/langs/yaml.mjs"),
      import("shiki/langs/sh.mjs"),
      import("shiki/langs/go.mjs"),
      import("shiki/langs/py.mjs"),
      rubyGrammar(),
      import("shiki/langs/sql.mjs"),
      import("shiki/langs/diff.mjs"),
    ],
  });
}
let highlighterPromise: ReturnType<typeof createHighlighter> | undefined;
export function sharedHighlighter() {
  highlighterPromise ??= createHighlighter().catch((error: unknown) => {
    highlighterPromise = undefined;
    throw error;
  });
  return highlighterPromise;
}
