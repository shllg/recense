import { type Contributor, newestPicks, type RevisionView, type ThreadView, tallyPicks } from "@recense/contract";
import { contributorKey } from "./contributors.ts";
import { questionDeck } from "./question-deck.ts";
import { pickLabels } from "./questions.ts";

type Comment = ThreadView["comments"][number];
type PickRow = NonNullable<Comment["pick"]> & {
  questionId: string;
  createdOn: ThreadView["createdOn"];
  state: ThreadView["state"];
  id: string;
  contributor: Contributor;
  body: string;
  html?: string | null;
  superseded?: true;
};

export function currentPick(row: PickRow) {
  return !row.superseded && !row.questionChanged;
}

function recommendations(threads: ThreadView[]) {
  const rows: PickRow[] = [];
  for (const { target, createdOn, state, comments, needsYou } of threads) {
    if (needsYou || target.kind !== "question") continue;
    for (const { id, contributor, pick, body, html } of comments) {
      if (pick && contributor)
        rows.push({ questionId: target.questionId, createdOn, state, id, contributor, body, html, ...pick });
    }
  }
  const groups = new Map<string, PickRow[]>();
  // Include dismissed replacements in newestPicks, so they cannot revive an earlier pick.
  const newest = new Set(newestPicks(rows));
  for (const row of rows) {
    if (!newest.has(row)) {
      // Keep the decision in Reasons even when its contributor has picked again.
      if (!row.stands) continue;
      row.superseded = true;
    }
    const group = groups.get(row.questionId);
    if (group) group.push(row);
    else groups.set(row.questionId, [row]);
  }
  return groups;
}

export function pickTally(rows: PickRow[]) {
  const sets = new Map<string, { count: number; labels: string }>();
  let total = 0;
  for (const row of rows) {
    if (!currentPick(row)) continue;
    total++;
    const key = JSON.stringify(row.choices.map(({ id }) => id).sort());
    const group = sets.get(key);
    if (group) group.count++;
    else sets.set(key, { count: 1, labels: pickLabels(row) });
  }
  const groups = [...sets.values()];
  return { total, groups, majority: groups.find(({ count }) => count > total / 2) };
}

export function questionPicks(
  view: Pick<RevisionView, "seq" | "questionSet" | "threads"> | undefined,
  writable: boolean,
) {
  const groups = recommendations(view?.questionSet ? view.threads : []);
  const take = new Map<string, string[]>();
  const summaries = new Map<string, { labels?: string; decision?: string; differ: boolean; key?: string }>();
  const offers = new Map<string, string[]>();
  if (view && groups.size) {
    // The regular deck excludes answers sent on this revision, even if Comments
    // temporarily opens their card. A question asked again belongs in the deck.
    for (const { question, draft } of questionDeck(view.questionSet, view.threads).deck) {
      if (draft) continue;
      const rows = groups.get(question.id);
      if (!rows) continue;
      const current = rows.filter(currentPick);
      if (writable) for (const row of current) take.set(contributorKey(row.contributor), []);
      const standing = rows.find((row) => row.stands);
      // Earlier decisions count in the tally but aren't newer than a standing decision.
      const shown = standing ? current.filter((row) => !row.followed || row.stands) : current;
      const first = shown[0];
      if (!standing && !first) continue;
      const agreed = tallyPicks(shown).agreed;
      const same = standing && first && tallyPicks([standing, first]).agreed;
      const labels = first && agreed && !same ? pickLabels(first) : undefined;
      let key: string | undefined;
      if (writable && labels && !current.some((row) => row.followed)) {
        const ids = current.map(({ id }) => id);
        key = JSON.stringify([view.seq, question.id, ...ids.toSorted()]);
        offers.set(key, ids);
      }
      summaries.set(question.id, {
        labels,
        decision: standing && pickLabels(standing),
        differ: !!first && !agreed,
        key,
      });
    }
    // Take checks the full set on screen, even for questions the reviewer already answered.
    for (const rows of groups.values())
      for (const row of rows) if (currentPick(row)) take.get(contributorKey(row.contributor))?.push(row.id);
  }
  return { groups, summaries, take, offers };
}
