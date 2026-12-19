import { expect, test } from "vitest";
import { publishItemKind, revisionItemKind } from "./item-kinds.ts";

test.each([
  { base: null, overview: "", roles: ["questions", "asset"], kind: "ask" },
  { base: null, overview: "", roles: ["questions", "diff"], kind: "ask" },
  { base: null, overview: "", roles: ["questions", "doc"], kind: "publish" },
  { base: null, overview: "", roles: [], kind: "publish" },
  { base: "a".repeat(40), overview: "", roles: ["questions"], kind: "review" },
  { base: null, overview: "Review this", roles: ["questions"], kind: "review" },
])("revision and publish agree for $roles, base $base, overview '$overview'", ({ base, overview, roles, kind }) => {
  const files = roles.map((role) => ({ role }));
  const writeup = { overview, tldr: "", decisions: null, topics: {} };
  expect(publishItemKind({ base, files, writeup })).toBe(kind);
  expect(
    revisionItemKind({
      base,
      writeupEmpty: !overview,
      files: files.filter((f) => f.role !== "questions"),
      questionSet: roles.includes("questions") ? { path: "set.json", version: 1, questions: [] } : undefined,
    }),
  ).toBe(kind);
});
