import type { Contributor } from "./second-opinion.ts";

type PickRow = {
  questionId: string;
  contributor: Contributor;
  state: string;
  questionChanged?: boolean;
};

/** Insertion order matters. Dismissing a replacement must never revive an older pick. */
export function newestPicks<T extends PickRow>(rows: readonly T[]): T[] {
  const latest = new Map<string, T>();
  for (const row of rows) {
    const key = JSON.stringify([row.questionId, row.contributor.name, row.contributor.label]);
    latest.delete(key);
    latest.set(key, row);
  }
  return [...latest.values()].filter((row) => row.state !== "resolved");
}

export function currentPicks<T extends PickRow>(rows: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const row of newestPicks(rows)) {
    if (row.questionChanged) continue;
    const group = groups.get(row.questionId);
    if (group) group.push(row);
    else groups.set(row.questionId, [row]);
  }
  return groups;
}

export function tallyPicks(rows: readonly { choices: readonly { id: string }[] }[]) {
  const counts = new Map<string, number>();
  for (const { choices } of rows) for (const { id } of choices) counts.set(id, (counts.get(id) ?? 0) + 1);
  const agreed = [...counts.values()].every((count) => count === rows.length)
    ? rows[0]?.choices.map(({ id }) => id)
    : undefined;
  return { total: rows.length, counts, agreed };
}
