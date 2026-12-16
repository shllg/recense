import type { ItemQueryNode } from "@recense/contract";
import { expect, test } from "vitest";
import { filterValues, nameChoices, pickerChoices, repositoryChoices } from "./item-filters.ts";
import { nameDigest } from "./sha256.ts";

test.each([0, 7, 12, 63])("repository IDs sharing %i digits use the shortest unique keys", (length) => {
  const prefix = "a".repeat(length);
  const first = { name: "App", id: prefix.padEnd(64, "b") };
  const second = { name: "\u0410pp", id: prefix.padEnd(64, "c") };
  const other = { name: "App", id: "d".repeat(64) };
  const keyLength = Math.max(7, length + 1);
  expect(repositoryChoices([second, other, first]).repository).toEqual([
    { ...second, key: second.id.slice(0, keyLength) },
    { ...other, key: "ddddddd" },
    { ...first, key: first.id.slice(0, keyLength) },
  ]);
});

test("a single repository keeps its name unchanged and shows a seven-digit key", () => {
  const repo = { name: "  Cafe\u0301 · \u202e1fedcba  ", id: "abcdef1".padEnd(64, "0") };
  expect(repositoryChoices([repo]).repository).toEqual([{ ...repo, key: "abcdef1" }]);
});

test("duplicate repository IDs use the full key", () => {
  const repo = { name: "App", id: "a".repeat(64) };
  expect(repositoryChoices([repo, repo]).repository).toEqual([
    { ...repo, key: repo.id },
    { ...repo, key: repo.id },
  ]);
});

test("keys account for live and removed repositories across the entire definition", () => {
  const live = { name: "a removed repository", id: "abcdef10".padEnd(64, "0") };
  const removed = "abcdef123456b".padEnd(64, "0");
  const other = "abcdef123456c".padEnd(64, "0");
  const condition = (...values: string[]) => ({ field: "repository" as const, op: "is" as const, values });
  const choices = repositoryChoices([live], {
    all: [condition(live.id, removed), { not: { any: [condition(other), condition(removed)] } }],
  });
  expect(choices.repository).toEqual([{ ...live, key: "abcdef10" }]);
  expect(choices.repositoryKeys).toEqual(
    new Map([
      [live.id, "abcdef10"],
      [removed, "abcdef123456b"],
      [other, "abcdef123456c"],
    ]),
  );
});

const emptyChoices = {
  kind: [],
  tag: [],
  group: [],
  machine: [],
  state: [],
  ...repositoryChoices([]),
  ...nameChoices("branch", []),
  ...nameChoices("project", []),
};

test("nested branch and project filters retain their chip keys when the page omits the names", () => {
  const branch = "m\u0430in";
  const project = "Par\u200bcel";
  const branchFilter: ItemQueryNode = { field: "branch", op: "is", values: [branch] };
  const projectFilter: ItemQueryNode = { field: "project", op: "is", values: [project] };
  const where: ItemQueryNode = {
    all: [{ not: { any: [branchFilter, projectFilter] } }],
  };
  const choices = {
    ...emptyChoices,
    ...nameChoices("branch", ["release"], where),
    ...nameChoices("project", [], where),
  };
  const branchKey = nameDigest(branch).slice(0, 7);
  const projectKey = nameDigest(project).slice(0, 7);
  expect(choices.branchKeys).toEqual(new Map([[branch, branchKey]]));
  expect(choices.projectKeys).toEqual(new Map([[project, projectKey]]));
  expect(filterValues(branchFilter, choices)).toEqual([{ value: branch, key: branchKey }]);
  expect(filterValues(projectFilter, choices)).toEqual([{ value: project, key: projectKey }]);
});

test.each([
  ["branch", "main", "m\u0430in"],
  ["project", "Parcel", "Par\u200bcel"],
] as const)("only the non-ASCII %s has a key in choices and chip text", (field, plain, variant) => {
  const names = [plain, variant];
  const choices = {
    ...emptyChoices,
    ...(field === "branch" ? nameChoices("branch", names) : nameChoices("project", names)),
  };
  const key = nameDigest(variant).slice(0, 7);
  expect(choices[field]).toEqual([
    { id: plain, name: plain },
    { id: variant, name: variant, key },
  ]);
  expect(filterValues({ field, op: "is", values: names }, choices)).toEqual([
    { value: plain },
    " or ",
    { value: variant, key },
  ]);
});

test("the branch picker keys search results together with page choices and missing selections", () => {
  const found = "m\u0430in";
  const missing = "mai\u200bn";
  const choices = {
    ...emptyChoices,
    ...nameChoices("branch", ["main", "release"]),
    branch: ["main", "release", found].map((id) => ({ id, name: id })),
  };
  expect(pickerChoices("branch", [missing], choices)).toEqual([
    { id: "main", name: "main" },
    { id: "release", name: "release" },
    { id: found, name: found, key: nameDigest(found).slice(0, 7) },
    { id: missing, name: missing, key: nameDigest(missing).slice(0, 7) },
  ]);
});
