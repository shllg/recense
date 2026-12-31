import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PublishManifest } from "../packages/contract/src/manifest.ts";
import type { RevisionView } from "../packages/contract/src/views.ts";
import { publishedId } from "./perf/seed.ts";
import type { DemoRound } from "./screenshots/demo.ts";
import type { Reviewer } from "./ui-demo.ts";

const codePath = "src/summary.ts";
const guidePath = "docs/weekly-summary.md";

export async function seedNeedsYou(
  { sealed, sealedRoot, env, server }: Parameters<DemoRound>[0], reviewer: Reviewer,
): Promise<string> {
  const repo = join(sealedRoot, "bulletin");
  mkdirSync(join(repo, "docs"), { recursive: true, mode: 0o700 });
  mkdirSync(join(repo, "src"), { mode: 0o700 });
  const git = (...args: string[]) => sealed.git(repo, env, ...args);
  git("init", "-q", "-b", "main");
  const source = (body: string) =>
    `type Update = { title: string; postedAt: number };\n\nexport function weeklySummary(updates: Update[]) {\n${body}\n}\n`;
  writeFileSync(join(repo, codePath), source("  return updates;"));
  writeFileSync(join(repo, guidePath), `# Weekly summary

On Monday mornings, subscribers get an email with up to five updates from the previous week.
The newest update comes first.

## Quiet weeks

If nobody posted an update, we skip that week's email.
`);
  git("add", ".");
  git("commit", "-qm", "Include every update in the weekly summary");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(repo, codePath), source(`  if (updates.length === 0) return null;
  return updates.toSorted((a, b) => b.postedAt - a.postedAt).slice(0, 5);`));

  const manifest: PublishManifest = {
    version: 1, title: "Shorten the weekly summary email", base, head: "worktree", main: "writeup",
    topics: [
      { slug: "delivery", title: "Delivery", summary: "Send an email only after an active week.", importance: 2 },
      { slug: "highlights", title: "Highlights", summary: "Show the five newest updates.", importance: 1 },
    ],
    files: [
      { path: codePath, role: "diff", topic: "highlights" },
      { path: guidePath, role: "doc", topic: "delivery" },
    ],
    writeup: {
      overview: "The summary now lists updates newest first and skips weeks with no activity.",
      tldr: "Subscribers get up to five updates on Monday mornings.", decisions: null,
      needsYou: [
        { kind: "decide", topic: "delivery", text: "Send the summary on Monday mornings." },
        {
          kind: "accept", topic: "highlights",
          text: "Limit each email to the five newest updates, even if an important announcement drops off the list.",
        },
        {
          kind: "confirm-drift", topic: "delivery",
          text: "Skip quiet weeks. The plan called for an email every week.",
        },
        { kind: "answer", text: "What subject line should readers see?" },
      ],
      topics: {
        delivery: { why: "An empty email gives subscribers nothing to read." },
        highlights: { why: "A short list is easier to scan on a phone." },
      },
    },
  };
  const file = join(sealedRoot, "bulletin.json");
  writeFileSync(file, JSON.stringify(manifest), { mode: 0o600 });
  const reviewId = publishedId(await server.cli(["publish", "--manifest", file], repo));
  const view = await reviewer("GET", `/api/v1/reviews/${reviewId}/revisions/1`) as RevisionView;
  if (view.writeup.needsYou?.length !== 4) throw new Error("The weekly summary is missing its four Needs you rows");
  return reviewId;
}
