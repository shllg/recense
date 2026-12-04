import { RenderedWriteup, type TopicMeta } from "@recense/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { buildWriteupDownload } from "../../../../../packages/core/src/render/download.ts";
import { renderWriteup } from "../../../../../packages/core/src/render/writeup.ts";
import { TOPIC_INDEX, usesOpeningCard, writeupPart } from "../../../../../packages/core/src/writeup-order.ts";
import { CommentSurface } from "../../test/comment-surface.tsx";
import { ToastProvider } from "../ui/Toast.tsx";
import { Writeup } from "./Writeup.tsx";

const reviewId = "11111111-1111-4111-8111-111111111111";
const topics: TopicMeta[] = [
  { slug: "seed", title: "Plant the seeds", summary: "Fill the raised bed.", importance: 20 },
  { slug: "water", title: "Water the garden", summary: "Keep the bed moist.", importance: 10 },
];

afterEach(cleanup);

function mount(writeup: RenderedWriteup, revision: number) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <CommentSurface>
          <Writeup
            reviewId={reviewId}
            revision={revision}
            writeup={writeup}
            topics={topics}
            threads={[]}
            changedBlocks={[]}
            phone={false}
          />
        </CommentSurface>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

function readingParts(keys: string[], openingCard: boolean) {
  return keys.map((key) => writeupPart(key, openingCard)).filter((part, index, parts) => part !== parts[index - 1]);
}

test.each([1, 2])("the laptop reader and download show the same reading order for revision %i", async (revision) => {
  const writeup = RenderedWriteup.parse(
    await renderWriteup(
      {
        tldr: "The bed is ready.",
        overview: "- **Goal:** Grow more plants.\n- Keep the soil loose.",
        needsYou: [{ kind: "decide", text: "Choose a seed." }],
        deviations: "Use a raised bed.",
        decisions: "Keep the soil.",
        glossary: "Bed means a planting area.",
        topics: { seed: { why: "Sow in rows.", body: "Space each row evenly." }, water: { why: "Water daily." } },
        ...(revision === 2
          ? {
              area: "Garden",
              whyItMatters: "More plants survive.",
              newInRevision: [{ text: "Added watering instructions." }],
              checked: [{ kind: "ran", text: "Tested drainage." }],
              notChecked: "Timing the sprinklers.",
              whereToLook: "- **Biggest risk:** Flooding.\n- Inspect the soil.",
              outOfScope: "The greenhouse.",
              context: "There is one raised bed.",
            }
          : {}),
      },
      topics,
    ),
  );

  const openingCard = usesOpeningCard(writeup);
  expect(openingCard).toBe(revision === 2);
  const { container } = mount(writeup, revision);
  const appKeys = [...container.querySelectorAll<HTMLElement>("[data-reading-section]")].map(
    (group) => group.dataset.readingSection ?? "",
  );

  const html = await buildWriteupDownload({
    title: "Garden review",
    writeup,
    topics,
    details: { project: null, branch: null, seq: revision, publishedAt: "2026-01-02T00:00:00Z", links: [] },
    resolveMedia: async () => null,
  });
  const doc = new DOMParser().parseFromString(html, "text/html");
  const headingKeys = new Map<string, string>(writeup.sections.map((section) => [section.label, section.key]));
  headingKeys.set("Topics", TOPIC_INDEX);
  headingKeys.set("Decisions & drift", "decisions");
  headingKeys.set("Checked", "checked");
  headingKeys.set("Needs you", "needsYou");
  for (const topic of topics) {
    const first = writeup.sections.find((section) => section.topic === topic.slug);
    if (first) headingKeys.set(topic.title, first.key);
  }
  const downloadKeys = [...doc.querySelectorAll("main > section > h2")].map((heading) => {
    const key = headingKeys.get(heading.textContent ?? "");
    if (key === undefined) throw new Error(`Unexpected writeup heading: ${heading.textContent}`);
    return key;
  });
  expect(readingParts(downloadKeys, openingCard)).toEqual(readingParts(appKeys, openingCard));
});
