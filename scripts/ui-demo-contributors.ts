import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PublishManifest } from "../packages/contract/src/manifest.ts";
import type { ContributionBatch, ContributionResult } from "../packages/contract/src/second-opinion.ts";
import type { RevisionView } from "../packages/contract/src/views.ts";
import { publishedId } from "./perf/seed.ts";
import type { DemoRound } from "./screenshots/demo.ts";
import type { Reviewer } from "./ui-demo.ts";

const codePath = "src/loans.ts";
const guidePath = "docs/loan-order.md";
const previewPath = "docs/loans.html";
const overview = "The loans list now shows the earliest due date first.";
const ties = "Books due on the same day keep their checkout order.";
const renewal = "Renewing a loan updates its place in the list.";
const today = "Due today";
const sortLine = "  return [...loans].sort((a, b) => a.dueDay - b.dueDay);";

export async function seedContributors(
  { sealed, sealedRoot, env, server }: Parameters<DemoRound>[0], reviewer: Reviewer,
): Promise<string> {
  const repo = join(sealedRoot, "library");
  mkdirSync(join(repo, "docs"), { recursive: true, mode: 0o700 });
  mkdirSync(join(repo, "src"), { mode: 0o700 });
  const git = (...args: string[]) => sealed.git(repo, env, ...args);
  git("init", "-q", "-b", "main");
  const source = (line: string) =>
    `type Loan = { title: string; dueDay: number };\n\nexport function listLoans(loans: Loan[]) {\n${line}\n}\n`;
  writeFileSync(join(repo, codePath), source("  return [...loans];"));
  writeFileSync(join(repo, guidePath), `# Loan order\n\n${ties}\n\n${renewal}\n`);
  writeFileSync(join(repo, previewPath), `<!doctype html><html><head><title>Loan preview</title></head><body>
<h1>Loan preview</h1>
<p>Field Guide to Mosses · ${today}</p>
<p>Winter Birds · Due tomorrow</p>
</body></html>
`);
  git("add", ".");
  git("commit", "-qm", "List books in checkout order");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(repo, codePath), source(sortLine));
  const manifest: PublishManifest = {
    version: 1, title: "Sort loans by due date", base, head: "worktree", main: "writeup",
    topics: [{ slug: "dates", title: "Due dates", summary: "Order books by their return date.", importance: 1 }],
    files: [
      { path: codePath, role: "diff", topic: "dates" },
      { path: guidePath, role: "doc", topic: "dates" },
      { path: previewPath, role: "doc", topic: "dates" },
    ],
    writeup: {
      overview, tldr: "The next book to return appears first.", decisions: null,
      topics: { dates: { why: "Readers can see which books to bring on their next visit." } },
    },
  };
  const file = join(sealedRoot, "loans.json");
  writeFileSync(file, JSON.stringify(manifest), { mode: 0o600 });
  const reviewId = publishedId(await server.cli(["publish", "--manifest", file], repo));
  const review = `/api/v1/reviews/${reviewId}`;
  const view = await reviewer("GET", `${review}/revisions/1`) as RevisionView;
  const intro = view.writeup.sections.flatMap((section) => section.blocks).find((block) => block.text === overview);
  const guide = view.docs.find((doc) => doc.path === guidePath);
  if (!intro || guide?.kind !== "markdown") throw new Error("Missing loan writeup or guide");
  const order = guide.blocks.find((block) => block.text === ties);
  const renew = guide.blocks.find((block) => block.text === renewal);
  if (!order || !renew) throw new Error("Missing loan order passages");

  const batches: ContributionBatch[] = [
    {
      revision: 1, label: "Library desk",
      comments: [
        {
          target: { kind: "writeup-span", blockId: intro.id, quote: overview },
          body: "Where do overdue books appear?",
        },
        {
          target: { kind: "doc-span", path: guidePath, blockId: order.id, quote: ties },
          body: "An example with two books due on Friday would help here.",
        },
        {
          target: { kind: "html-span", path: previewPath, quote: today },
          body: "Could we show the date too, so a printed list stays useful?",
        },
      ],
    },
    {
      revision: 1, label: "Catalog",
      comments: [
        {
          target: {
            kind: "lines", path: codePath, side: "new", start: 4, end: 4, lines: [sortLine], before: [], after: [],
          },
          body: "Does the input always arrive in checkout order when the dates match?",
        },
        {
          target: { kind: "file", path: codePath },
          body: "Please add a test that the original list keeps its order.",
        },
        {
          target: { kind: "topic", slug: "dates" },
          body: "Which time zone determines the return date?",
        },
      ],
    },
  ];
  const { code } = await reviewer("POST", `${review}/grants`, { scopes: ["comment"] });
  if (typeof code !== "string" || !code) throw new Error("Missing second-opinion code");
  const batchFile = join(sealedRoot, "loan-opinion.json");
  for (const batch of batches) {
    writeFileSync(batchFile, JSON.stringify(batch), { mode: 0o600 });
    const { posted, refused }: ContributionResult = JSON.parse(await server.cli([
      "opinion", `/r/${reviewId}`, "--code", code, "--post", batchFile,
    ], repo));
    if (refused[0]) throw new Error(`${batch.label} comment at index ${refused[0].at} failed with ${refused[0].reason}`);
    if (posted.length !== batch.comments.length) throw new Error(`Missing comments from ${batch.label}`);
  }
  await reviewer("POST", `${review}/threads`, {
    revision: 1,
    target: { kind: "doc-span", path: guidePath, blockId: renew.id, quote: renewal, prefix: "", suffix: "" },
    body: "Please say whether the list updates as soon as I renew a book.",
  });
  return reviewId;
}
