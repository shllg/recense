import { expect, test } from "vitest";
import { type Choice, repositoryChoices } from "./item-filters.ts";

function distinctLabels(repositories: Choice[]) {
  const choices = repositoryChoices(repositories);
  expect(choices.map(({ id }) => id)).toEqual(repositories.map(({ id }) => id));
  const labels = choices.map(({ name }) => name);
  for (const [index, repo] of repositories.entries()) {
    expect(labels[index]?.startsWith(repo.name)).toBe(true);
  }
  const keys = labels.map((label) =>
    label
      .normalize("NFC")
      .replace(/[\p{DI}\p{Cf}]/gu, "")
      .replace(/\s+/gu, " ")
      .trim()
      .toLowerCase(),
  );
  expect(new Set(keys).size).toBe(repositories.length);
  return labels;
}

test("duplicate repository names get key prefixes and a unique name stays bare", () => {
  expect(
    distinctLabels([
      { name: "App", id: "b".repeat(64) },
      { name: "Library", id: "c".repeat(64) },
      { name: "App", id: "a".repeat(64) },
    ]),
  ).toEqual(["App · bbbbbbb", "Library", "App · aaaaaaa"]);
});

test("listing the same repository twice returns both choices with the full key", () => {
  const repo = { name: "App", id: "a".repeat(64) };
  const expected = { id: repo.id, name: `App · ${repo.id}` };
  expect(repositoryChoices([repo, repo])).toEqual([expected, expected]);
});

test.each([7, 12, 63])("repository keys sharing %i digits use the first distinguishing digit", (length) => {
  const prefix = "a".repeat(length);
  expect(
    distinctLabels([
      { name: "App", id: prefix.padEnd(64, "b") },
      { name: "App", id: prefix.padEnd(64, "c") },
    ]),
  ).toEqual([`App · ${prefix}b`, `App · ${prefix}c`]);
});

test("a plain repository name that matches a generated label also gets a suffix", () => {
  expect(
    distinctLabels([
      { name: "App", id: "a".repeat(64) },
      { name: "App", id: "b".repeat(64) },
      { name: "App · aaaaaaa", id: "c".repeat(64) },
    ]),
  ).toEqual(["App · aaaaaaaa", "App · bbbbbbb", "App · aaaaaaa · ccccccc"]);
});

test.each([
  ["canonical normalization", "Café", "Cafe\u0301"],
  ["case", "Library", "library"],
  ["zero-width space", "App", "A\u200bpp"],
  ["bidi formatting", "App", "A\u202app"],
  ["variation selector", "App", "App\ufe0f"],
  ["whitespace", "Demo App", "  Demo\t  App  "],
])("repository names equivalent under %s retain their original text and get key prefixes", (_, first, second) => {
  expect(
    distinctLabels([
      { name: first, id: "a".repeat(64) },
      { name: second, id: "b".repeat(64) },
    ]),
  ).toEqual([`${first} · aaaaaaa`, `${second} · bbbbbbb`]);
});
