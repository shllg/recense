import { expect, test } from "vitest";
import { repositoryChoices } from "./item-filters.ts";

test.each([0, 7, 12, 63])("repository IDs sharing %i digits use the shortest unique keys", (length) => {
  const prefix = "a".repeat(length);
  const first = { name: "App", id: prefix.padEnd(64, "b") };
  const second = { name: "Аpp", id: prefix.padEnd(64, "c") };
  const other = { name: "App", id: "d".repeat(64) };
  const keyLength = Math.max(7, length + 1);
  expect(repositoryChoices([second, other, first])).toEqual([
    { ...second, key: second.id.slice(0, keyLength) },
    { ...other, key: "ddddddd" },
    { ...first, key: first.id.slice(0, keyLength) },
  ]);
});

test("a single repository keeps its name unchanged and shows a seven-digit key", () => {
  const repo = { name: "  Cafe\u0301 · \u202e1fedcba  ", id: "abcdef1".padEnd(64, "0") };
  expect(repositoryChoices([repo])).toEqual([{ ...repo, key: "abcdef1" }]);
});

test("duplicate repository IDs use the full key", () => {
  const repo = { name: "App", id: "a".repeat(64) };
  expect(repositoryChoices([repo, repo])).toEqual([
    { ...repo, key: repo.id },
    { ...repo, key: repo.id },
  ]);
});
