import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PublishManifest } from "../packages/contract/src/manifest.ts";
import type { QuestionSet } from "../packages/contract/src/questions.ts";
import type { RevisionView } from "../packages/contract/src/views.ts";
import { publishedId } from "./perf/seed.ts";
import type { DemoRound } from "./screenshots/demo.ts";
import type { Reviewer } from "./ui-demo.ts";

const questionsPath = "questions.json";

function writeQuestions(folder: string, set: QuestionSet) {
  writeFileSync(join(folder, questionsPath), JSON.stringify(set), { mode: 0o600 });
}

async function checkQuestions(reviewer: Reviewer, id: string, title: string) {
  const view = await reviewer("GET", `/api/v1/reviews/${id}/revisions/1`) as RevisionView;
  const questions = view.questionSet?.questions;
  if (questions?.length !== 2 || !questions.every(({ open }) => open))
    throw new Error(`Expected two open questions for ${title}`);
  return view;
}

export async function seedQuestionsPub(
  { sealed, sealedRoot, env, server }: Parameters<DemoRound>[0], reviewer: Reviewer,
): Promise<string> {
  const folder = join(sealedRoot, "watering-plan");
  mkdirSync(folder, { mode: 0o700 });
  sealed.git(folder, env, "init", "-q");
  const doc = "watering.md";
  const title = "Weekend watering at the community garden";
  writeFileSync(join(folder, doc), `# ${title}

One volunteer takes each morning shift. Start with the seed trays, then check the raised beds.
Press a finger into the soil. If it feels damp just below the surface, skip that bed.

## Before you leave

Refill the watering cans and mark the beds you watered on the clipboard.
Leave a note for the next volunteer if any seedlings look dry.
`, { mode: 0o600 });
  writeQuestions(folder, {
    version: 1, intro: "Help us finish the watering plan before volunteers sign up for weekend shifts.",
    questions: [
      {
        id: "evening-check", type: "yes-no", prompt: "Should we check the seed trays again at dusk?",
        context: "The shallow trays dry out faster than the raised beds on sunny afternoons.",
      },
      {
        id: "clipboard", type: "one", prompt: "Where should we keep the clipboard?",
        options: [
          { id: "shed", label: "Inside the shed door", recommended: true },
          { id: "bench", label: "Under the potting bench" },
        ],
      },
    ],
  });
  const id = publishedId(await server.cli([
    "publish", doc, "--questions", questionsPath, "--title", title, "--key", "watering-plan", "--json",
  ], folder));
  await checkQuestions(reviewer, id, title);
  return id;
}

export async function seedQuestionsReview(
  { sealed, sealedRoot, env, server }: Parameters<DemoRound>[0], reviewer: Reviewer,
): Promise<string> {
  const repo = join(sealedRoot, "garden-reminders");
  mkdirSync(repo, { mode: 0o700 });
  const git = (...args: string[]) => sealed.git(repo, env, ...args);
  git("init", "-q", "-b", "main");
  const code = "reminder.ts";
  const guide = "reminders.md";
  writeFileSync(join(repo, code), `export function shouldRemind(onDuty: boolean) {
  return onDuty;
}
`, { mode: 0o600 });
  writeFileSync(join(repo, guide), `# Watering reminders

On the morning of your shift, check for a reminder before heading to the garden.
We skip the reminder if the rain gauge recorded at least 5 mm overnight.
If the gauge has no reading, check the soil when you arrive.
`, { mode: 0o600 });
  writeQuestions(repo, {
    version: 1, intro: "Choose what volunteers see on the morning of their shift.",
    questions: [
      {
        id: "delivery", type: "one", prompt: "When should the reminder arrive?",
        options: [
          { id: "hour", label: "An hour before the shift", recommended: true },
          { id: "half-hour", label: "Half an hour before the shift" },
        ],
      },
      { id: "reading", type: "yes-no", prompt: "Include the rain gauge reading in the reminder?" },
    ],
  });
  git("add", ".");
  git("commit", "-qm", "Remind every volunteer on duty");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(repo, code), `export function shouldRemind(onDuty: boolean, rainMm: number | null) {
  return onDuty && (rainMm === null || rainMm < 5);
}
`, { mode: 0o600 });

  const manifest: PublishManifest = {
    version: 1, title: "Skip watering reminders after rain", base, head: "worktree", main: "writeup",
    topics: [
      { slug: "rain", title: "Overnight rain", summary: "Check the rain gauge before sending a reminder.", importance: 1 },
    ],
    files: [
      { path: code, role: "diff", topic: "rain" },
      { path: guide, role: "doc", topic: "rain" },
      { path: questionsPath, role: "questions" },
    ],
    writeup: {
      overview: "Volunteers used to get a reminder every shift, even when overnight rain had soaked the beds.",
      tldr: "The garden now skips the morning reminder after 5 mm of rain.", decisions: null,
      needsYou: [
        { kind: "decide", topic: "rain", text: "Skip the reminder after at least 5 mm of overnight rain." },
        { kind: "accept", topic: "rain", text: "Send the reminder if the rain gauge has no reading." },
      ],
      topics: { rain: { why: "Volunteers can save a trip when the beds are already wet." } },
    },
  };
  const file = join(sealedRoot, "garden-reminders.json");
  writeFileSync(file, JSON.stringify(manifest), { mode: 0o600 });
  const id = publishedId(await server.cli(["publish", "--manifest", file], repo));
  const view = await checkQuestions(reviewer, id, manifest.title);
  const rows = view.writeup?.needsYou;
  if (rows?.length !== 2 || !rows.every(({ question }) => question?.open))
    throw new Error("Expected two open Needs you rows for the watering reminders");
  return id;
}
