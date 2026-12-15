import type { ItemQueryNode } from "@recense/contract";
import { expect, test } from "vitest";
import { filterValues, nameChoices, pickerChoices, repositoryChoices } from "./item-filters.ts";
import { sha256Hex } from "./sha256.ts";

test.each([0, 7, 12, 63])("repository IDs sharing %i digits use the shortest unique keys", (length) => {
  const prefix = "a".repeat(length);
  const first = { name: "App", id: prefix.padEnd(64, "b") };
  const second = { name: "Аpp", id: prefix.padEnd(64, "c") };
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

test("branches and projects compare page names with nested filter values for their own field", () => {
  const branch = "m\u0430in";
  const project = "Par\u200bcel";
  const condition: ItemQueryNode = { field: "branch", op: "is", values: [branch] };
  const where: ItemQueryNode = {
    all: [{ not: { any: [condition, { field: "project", op: "is", values: [project] }] } }],
  };
  const choices = {
    ...emptyChoices,
    ...nameChoices("branch", ["main", "Parcel"], where),
    ...nameChoices("project", ["Parcel", "main"], where),
  };
  const key = (name: string) => sha256Hex(name).slice(0, 7);
  expect(choices.branchKeys).toEqual(
    new Map([
      ["main", key("main")],
      [branch, key(branch)],
    ]),
  );
  expect(choices.projectKeys).toEqual(
    new Map([
      ["Parcel", key("Parcel")],
      [project, key(project)],
    ]),
  );
  expect(choices.branch).toEqual([
    { id: "main", name: "main", key: key("main") },
    { id: "Parcel", name: "Parcel" },
  ]);
  expect(choices.project).toEqual([
    { id: "Parcel", name: "Parcel", key: key("Parcel") },
    { id: "main", name: "main" },
  ]);
  expect(filterValues(condition, choices)).toEqual([{ value: branch, key: key(branch) }]);
});

test("the branch picker keys search results together with page choices and missing selections", () => {
  const found = "m\u0430in";
  const missing = "mai\u200bn";
  const choices = {
    ...emptyChoices,
    ...nameChoices("branch", ["main", "release"]),
    branch: ["main", "release", found].map((id) => ({ id, name: id })),
  };
  expect(pickerChoices("branch", [missing], choices)).toEqual(
    ["main", "release", found, missing].map((id) => ({
      id,
      name: id,
      key: id === "release" ? undefined : sha256Hex(id).slice(0, 7),
    })),
  );
});
