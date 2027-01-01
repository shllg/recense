import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NeedsYouItem, PublishManifest } from "../packages/contract/src/manifest.ts";
import { NEEDS_YOU_PATH } from "../packages/contract/src/needs-you.ts";
import type { QuestionOption } from "../packages/contract/src/questions.ts";
import type { RevisionView } from "../packages/contract/src/views.ts";
import type { WaitResult } from "../packages/contract/src/wait.ts";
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

export async function seedNeedsYouAnswered(
  { sealed, sealedRoot, env, server }: Parameters<DemoRound>[0], reviewer: Reviewer,
): Promise<string> {
  const folder = join(sealedRoot, "transfers");
  mkdirSync(folder, { mode: 0o700 });
  sealed.git(folder, env, "init", "-q");
  const file = join(sealedRoot, "transfers.json");
  const transferWindow = { kind: "decide", text: "Allow 30 minutes to change buses." } as const;
  async function publish(reviewId?: string) {
    const manifest: PublishManifest = {
      version: 1, title: "Let riders change buses on one ticket", main: "writeup", topics: [], files: [],
      writeup: {
        overview: reviewId ? "The transfer clock now starts when riders tap off the first bus."
          : "Riders who change buses on the way home currently pay twice.",
        tldr: "A single ticket covers two buses on the same journey.",
        decisions: reviewId ? "The first transfer is free. The ticket says “City transfer”." : null,
        topics: {},
        needsYou: reviewId ? [
          transferWindow,
          { kind: "decide", text: "Show a countdown on the ticket in the app." },
        ] : [
          { kind: "accept", text: "Let riders change buses once at no extra charge." },
          transferWindow,
          { kind: "answer", text: "What should we call the ticket?" },
        ],
      },
    };
    writeFileSync(file, JSON.stringify(manifest), { mode: 0o600 });
    const target = reviewId ? ["--review", reviewId] : ["--key", "transfers"];
    return publishedId(await server.cli(["publish", "--manifest", file, ...target], folder));
  }

  const reviewId = await publish();
  const review = `/api/v1/reviews/${reviewId}`;
  const first = await reviewer("GET", `${review}/revisions/1`) as RevisionView;
  const [fare, duration, name] = first.writeup.needsYou?.map(({ question }) => question?.id) ?? [];
  if (!fare || !duration || !name) throw new Error("Missing transfer questions");
  const answers = [
    { questionId: fare, choices: ["yes"], body: "", reply: "The second bus now accepts the same ticket." },
    {
      questionId: duration, choices: ["no"], body: "A late bus could use up the whole allowance.",
      reply: "The clock now starts when you tap off, so a delay on the first bus costs you nothing.",
    },
    { questionId: name, choices: [], body: "City transfer", reply: "The ticket now reads “City transfer”." },
  ];
  for (const { questionId, choices, body } of answers)
    await reviewer("POST", `${review}/threads`, {
      revision: 1, target: { kind: "question", path: NEEDS_YOU_PATH, questionId }, answer: { choices }, body,
    });
  await reviewer("POST", `${review}/sends`, { revision: 1, kind: "go" });
  const save = join(sealedRoot, "transfers-wait");
  mkdirSync(save, { mode: 0o700 });
  const feedback = await server.cli(["wait", reviewId, "--timeout", "60", "--save", save], folder);
  const delivered: WaitResult = JSON.parse(feedback);
  if (delivered.kind !== "go") throw new Error("The agent did not receive the transfer answers");
  const commentFor = (questionId: string) => {
    const comment = delivered.comments.find((entry) => entry.answer?.questionId === questionId);
    if (!comment?.answer?.needsYou) throw new Error(`Missing transfer answer to ${questionId}`);
    return comment;
  };
  for (const { questionId, reply } of answers)
    await server.cli(["reply", commentFor(questionId).id, "--status", "fixed", "--body", reply], folder);

  // An answer sent on revision 1 alone would leave the row open again on revision 2.
  const durationThread = commentFor(duration).threadId;
  const nameThread = commentFor(name).threadId;
  await reviewer("POST", `/api/v1/threads/${durationThread}/comments`, {
    revision: 1, answer: { choices: ["yes"] }, body: "",
  });
  await reviewer("POST", `/api/v1/threads/${nameThread}/comments`, {
    revision: 1, answer: { choices: [] }, body: "City transfer pass",
  });
  if (await publish(reviewId) !== reviewId) throw new Error("The transfer update started a different review");
  const second = await reviewer("GET", `${review}/revisions/2`) as RevisionView;
  const rows = second.writeup.needsYou;
  const kept = second.threads.find(({ id }) => id === durationThread);
  const previous = rows?.[0]?.question;
  const next = rows?.[1]?.question;
  if (!kept || kept.questionChanged || rows?.length !== 2 || previous?.id !== duration || previous.open ||
      !next?.open || answers.some(({ questionId }) => questionId === next.id))
    throw new Error("Expected one answered transfer question and one new open row");
  const removed = second.threads.find(({ id }) => id === nameThread);
  if (!removed?.needsYou || !removed.comments.some((comment) => !comment.sent && comment.answer))
    throw new Error("The removed ticket name is missing its draft");
  return reviewId;
}

export async function seedNeedsYouOptions(
  { sealed, sealedRoot, env, server }: Parameters<DemoRound>[0], reviewer: Reviewer,
): Promise<string> {
  const folder = join(sealedRoot, "bakery");
  mkdirSync(folder, { mode: 0o700 });
  sealed.git(folder, env, "init", "-q");
  const needsYou: (NeedsYouItem & { options?: QuestionOption[] })[] = [
    {
      kind: "decide", text: "Should we hold bread for one hour or two?",
      options: [
        { id: "one-hour", label: "One hour", recommended: true },
        { id: "two-hours", label: "Two hours" },
      ],
    },
    { kind: "decide", text: "Text customers when their bread is ready." },
    {
      kind: "decide", text: "What should we do with unclaimed loaves?",
      options: [
        {
          id: "shelf",
          label: "Put the loaves back on the shelf as soon as the hold ends so anyone in the shop can buy them.",
        },
        {
          id: "waitlist",
          label: "Offer each loaf to the next person on the waiting list and give them 30 minutes to pick it up.",
        },
        {
          id: "call",
          label: "Call the customer before releasing the order and hold it for another hour if they are on their way.",
        },
        {
          id: "closing",
          label: "Keep the bread behind the counter until closing time so late customers can still collect their orders.",
        },
        {
          id: "discount",
          label: "Sell the loaves at half price during the last hour of the day and mark them down on the chalkboard.",
        },
        {
          id: "donate", recommended: true,
          label: "Set the bread aside for the community kitchen and add it to the basket that volunteers collect each day at closing time.",
        },
      ],
    },
    { kind: "accept", text: "Limit reservations to two loaves per customer." },
  ];
  const manifest: PublishManifest = {
    version: 1, title: "Reserve bread for pickup", main: "writeup", topics: [], files: [],
    writeup: {
      overview: "The bakery often sells out before customers can get there after work.",
      tldr: "Customers can reserve a loaf online and pay at the counter.",
      decisions: null, topics: {}, needsYou,
    },
  };
  const file = join(sealedRoot, "bakery.json");
  writeFileSync(file, JSON.stringify(manifest), { mode: 0o600 });
  const reviewId = publishedId(await server.cli(["publish", "--manifest", file, "--key", "bakery"], folder));
  const view = await reviewer("GET", `/api/v1/reviews/${reviewId}/revisions/1`) as RevisionView;
  if (view.writeup.needsYou?.length !== 4) throw new Error("The bakery review is missing its four Needs you rows");
  return reviewId;
}
