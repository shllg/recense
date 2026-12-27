import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ContributionBatch, ContributionResult, ContributorComment } from "../packages/contract/src/second-opinion.ts";
import type { DemoRound } from "./screenshots/demo.ts";
import type { Reviewer } from "./ui-demo.ts";

function pick(questionId: string, choices: string[], body: string): ContributorComment {
  return { target: { kind: "question", path: "questions.json", questionId }, pick: { choices }, body };
}

type PicksContext = { sealedRoot: string; server: Pick<Parameters<DemoRound>[0]["server"], "cli"> };

export async function seedPicks(
  { sealedRoot, server }: PicksContext, reviewer: Reviewer, reviewId: string,
): Promise<void> {
  const batches: ContributionBatch[] = [
    {
      revision: 2, label: "Juniper",
      comments: [
        pick("export-next", ["yes"], "We can try the download at the next handover."),
        pick("export-format", ["csv"], "Reviewers can open **CSV** directly in a spreadsheet."),
        pick("export-columns", ["title", "branch"], "The branch tells apart issues with the same title."),
      ],
    },
    {
      revision: 2, label: "Sorrel",
      comments: [
        pick("export-next", ["yes"], "A saved list would show which issues moved this week."),
        pick("export-format", ["csv"], "CSV keeps each field in a column reviewers can sort."),
        pick("export-columns", ["branch", "title"], "Sort by branch and scan the titles for the next task."),
      ],
    },
    {
      revision: 2, label: "Oak",
      comments: [
        pick("export-next", ["yes"], "The owner already copies these rows by hand."),
        pick("export-format", ["json"], "Scripts can compare two exports by field name even if columns move."),
      ],
    },
  ];
  const { code } = await reviewer("POST", `/api/v1/reviews/${reviewId}/grants`, { scopes: ["comment", "pick"] });
  if (typeof code !== "string" || !code) throw new Error("Missing second-opinion code");
  const file = join(sealedRoot, "export-opinion.json");
  for (const batch of batches) {
    writeFileSync(file, JSON.stringify(batch), { mode: 0o600 });
    const { posted, refused }: ContributionResult = JSON.parse(await server.cli([
      "opinion", `/r/${reviewId}`, "--code", code, "--post", file,
    ], join(sealedRoot, "ask-demo")));
    if (refused[0]) throw new Error(`${batch.label} pick at index ${refused[0].at} failed with ${refused[0].reason}`);
    if (posted.length !== batch.comments.length) throw new Error(`Missing picks from ${batch.label}`);
  }
}
