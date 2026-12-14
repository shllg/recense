// @vitest-environment happy-dom
import { LIMITS } from "@recense/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { type ComponentProps, createElement, Fragment, useLayoutEffect } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { type RenderEffects, renderDoc } from "../../../../../packages/core/src/render/markdown.ts";
import { ToastProvider } from "../ui/Toast.tsx";
import { DocView } from "./DocView.tsx";

type Edges = { start: number; end: number };
const emptyStamps = () => ({ setup: { start: NaN, end: NaN }, cleanup: { start: NaN, end: NaN } });
let stamps = emptyStamps();

// Sibling layout effects clean up in tree order during mutation and set up in tree order during layout, so each difference spans only the card's effects.
function Probe({ edge }: { edge: keyof Edges }) {
  useLayoutEffect(() => {
    stamps.setup[edge] = performance.now();
    return () => {
      stamps.cleanup[edge] = performance.now();
    };
  });
  return null;
}

vi.mock("./GlossaryTerms.tsx", async (importOriginal) => {
  const { GlossaryTerms } = await importOriginal<typeof import("./GlossaryTerms.tsx")>();
  return {
    GlossaryTerms: (props: ComponentProps<typeof GlossaryTerms>) =>
      createElement(
        Fragment,
        null,
        createElement(Probe, { edge: "start" }),
        createElement(GlossaryTerms, props),
        createElement(Probe, { edge: "end" }),
      ),
  };
});

const terms = Array.from(
  { length: LIMITS.glossaryTerms },
  (_, i) => `Vel${String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26))}rin`,
);
const prose = (
  "The survey team walked the length of the ridge and recorded the depth of the snow beside each trail marker. " +
  "On the return trip they compared the new readings with the figures in the field guide. "
)
  .repeat(3)
  .trimEnd();

function guide(paragraphLimit: number) {
  const glossary = `## Glossary\n\n${terms.map((term) => `- **${term}:** A trail marker.\n`).join("")}`;
  const mentions = terms.map((term) => ` They recorded ${term}.`);
  // Reserve the glossary and first uses before filling the remaining bytes with whole paragraphs.
  let bytes = Buffer.byteLength(glossary + mentions.join(""));
  const paragraphs: string[] = [];
  for (let i = 0; i < paragraphLimit; i++) {
    const heading = i % 10 === 0 ? `## Survey ${i / 10 + 1}\n\n` : "";
    const paragraph = heading + prose;
    bytes += Buffer.byteLength(paragraph) + 2;
    if (bytes > LIMITS.markdownDocBytes) break;
    paragraphs.push(paragraph);
  }
  for (const [i, mention] of mentions.entries()) {
    const index = Math.floor((i * paragraphs.length) / mentions.length);
    paragraphs[index] += mention;
  }
  return [...paragraphs, glossary].join("\n\n");
}

function elapsed({ start, end }: Edges) {
  expect(start).not.toBeNaN();
  expect(end).not.toBeNaN();
  return end - start;
}

function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const low = sorted[Math.floor((values.length - 1) / 2)];
  const high = sorted[Math.floor(values.length / 2)];
  if (low === undefined || high === undefined) throw new Error("Missing benchmark samples");
  return (low + high) / 2;
}

afterEach(cleanup);

test.each([
  { bench: "glossary-card-effect-1mib", paragraphLimit: Infinity },
  { bench: "glossary-card-effect-short", paragraphLimit: terms.length },
])("$bench", async ({ bench, paragraphLimit }) => {
  const markdown = guide(paragraphLimit);
  const markdownBytes = Buffer.byteLength(markdown);
  expect(markdownBytes).toBeLessThanOrEqual(LIMITS.markdownDocBytes);
  if (paragraphLimit === Infinity) expect(markdownBytes).toBeGreaterThanOrEqual(1_000_000);
  const effects: RenderEffects = {};
  const blocks = await renderDoc(markdown, "guide.md", undefined, undefined, effects);
  expect(effects.terms).toHaveLength(LIMITS.glossaryTerms);
  const doc = { path: "guide.md", kind: "markdown" as const, blocks, terms: effects.terms };
  const props: ComponentProps<typeof DocView> = {
    reviewId: "11111111-1111-4111-8111-111111111111",
    revision: 2,
    docs: [doc],
    openDoc: doc,
    search: { rev: 2, tab: "docs", doc: doc.path },
    targeted: false,
    onOpenDoc: () => {},
    threads: [],
    changedBlocks: [],
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const tree = () =>
    createElement(QueryClientProvider, { client }, createElement(ToastProvider, null, createElement(DocView, props)));
  stamps = emptyStamps();
  const { container, rerender } = render(tree());
  const ms = elapsed(stamps.setup);
  expect(stamps.cleanup.start).toBeNaN();
  expect(stamps.cleanup.end).toBeNaN();
  const body = container.querySelector(".em-doc-body");
  if (!body) throw new Error("Missing Markdown doc body");
  const marks = body.querySelectorAll("span.recense-term");
  expect(Array.from(marks, (mark) => mark.textContent)).toEqual(terms);
  expect(body.querySelectorAll("li span.recense-term")).toHaveLength(0);
  expect(body.querySelectorAll('span.recense-term[role="button"]')).toHaveLength(LIMITS.glossaryTerms);
  const counts = {
    marks: marks.length,
    blocks: blocks.length,
    elements: body.querySelectorAll("*").length,
    markdownBytes,
  };
  const mount = { bench, phase: "mount", ms, ...counts };
  process.stdout.write(`${JSON.stringify(mount)}\n`);

  const sample = () => {
    stamps = emptyStamps();
    rerender(tree());
    const cleanupMs = elapsed(stamps.cleanup);
    const setupMs = elapsed(stamps.setup);
    return { cleanupMs, setupMs, total: cleanupMs + setupMs };
  };
  for (let i = 0; i < 3; i++) sample();
  const samples = Array.from({ length: 20 }, sample);
  const totals = samples.map((s) => s.total);
  const measurement = {
    bench,
    phase: "rerender",
    ms: median(totals),
    minMs: Math.min(...totals),
    maxMs: Math.max(...totals),
    cleanupMs: median(samples.map((s) => s.cleanupMs)),
    setupMs: median(samples.map((s) => s.setupMs)),
    runs: samples.length,
    ...counts,
  };
  process.stdout.write(`${JSON.stringify(measurement)}\n`);
});
