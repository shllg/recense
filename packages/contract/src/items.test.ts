import { expect, test } from "vitest";
import {
  ItemBranchRequest,
  ItemBranchResult,
  ItemProjectRequest,
  ItemProjectResult,
  ItemQueryDefinition,
  type ItemQueryNode,
  ItemQueryRequest,
  ItemQueryResult,
  withinItemQueryLimits,
} from "./items.ts";
import { LIMITS } from "./limits.ts";

const definition = { version: 1, sort: "updated", limit: null } as const;
const pub = { field: "kind", op: "is", values: ["publish"] } satisfies ItemQueryNode;
const withNode = (where: unknown, version: 1 | 2 = 1) => ({ ...definition, version, where });

test("branch search preserves whitespace and bounds the raw term by the branch length", () => {
  const q = ` ${"x".repeat(LIMITS.pathChars - 2)} `;
  expect(ItemBranchRequest.parse({ q })).toEqual({ q });
  for (const body of [{}, { q: "" }, { q: " \t\u00a0" }, { q: `${q} ` }, { q, extra: true }])
    expect(ItemBranchRequest.safeParse(body).success).toBe(false);
});

test("the items page and branch search bound their branch choices", () => {
  const branches = Array.from({ length: LIMITS.itemBranchChoices }, (_, i) => `feature/alpha-${i}`);
  expect(ItemQueryResult.shape.branches.parse(undefined)).toEqual([]);
  expect(ItemBranchResult.safeParse({}).success).toBe(false);
  for (const schema of [ItemQueryResult.shape.branches, ItemBranchResult.shape.branches]) {
    expect(schema.parse(branches)).toEqual(branches);
    expect(schema.safeParse([...branches, "feature/beta"]).success).toBe(false);
    expect(schema.safeParse([""]).success).toBe(false);
  }
});

test("project search preserves whitespace and bounds the raw term by the project length", () => {
  const q = ` ${"x".repeat(LIMITS.titleChars - 2)} `;
  for (const term of [q, " ", " \t\u00a0"]) expect(ItemProjectRequest.parse({ q: term })).toEqual({ q: term });
  for (const body of [{}, { q: "" }, { q: `${q} ` }, { q, extra: true }])
    expect(ItemProjectRequest.safeParse(body).success).toBe(false);
});

test("the items page and project search bound their project choices", () => {
  const projects = Array.from({ length: LIMITS.itemProjectChoices }, (_, i) => `atlas-${i}`);
  expect(ItemProjectResult.safeParse({}).success).toBe(false);
  for (const schema of [ItemQueryResult.shape.projects, ItemProjectResult.shape.projects]) {
    expect(schema.parse(projects)).toEqual(projects);
    expect(schema.safeParse([...projects, "harbor-docs"]).success).toBe(false);
    expect(schema.safeParse([""]).success).toBe(false);
    expect(schema.safeParse(["x".repeat(LIMITS.titleChars + 1)]).success).toBe(false);
  }
});

test("valid definitions and temporary searches trim their text independently", () => {
  const request = ItemQueryRequest.parse({
    definition: withNode({ all: [pub, { not: { any: [{ field: "text", op: "matches", value: "  Main  " }] } }] }),
    search: " Parcel ",
  });
  expect(request.search).toBe("Parcel");
  expect(request.definition.where).toEqual({
    all: [pub, { not: { any: [{ field: "text", op: "matches", value: "Main" }] } }],
  });
  expect(ItemQueryDefinition.parse(definition)).toEqual(definition);
});

test("rejects unknown syntax and invalid operands", () => {
  for (const invalid of [
    { ...definition, version: 3 },
    { ...definition, search: "x" },
    { ...definition, limit: 10001 },
    { ...definition, sort: "title" },
    withNode({ ...pub, field: "state" }),
    withNode({ ...pub, op: "contains" }),
    withNode({ ...pub, values: ["publish", "publish"] }),
    withNode({ ...pub, value: "publish" }),
    withNode({ all: [pub], extra: true }),
    withNode({ any: [] }),
    withNode({ not: pub, all: [pub] }),
    withNode({ field: "text", op: "is", value: "abc" }),
    withNode({ field: "text", op: "matches", value: " " }),
    withNode({ field: "waiting", op: "is", values: [] }),
    withNode({ field: "waiting", op: "isNot", value: false }),
    withNode({ field: "machine", op: "is", values: ["Archive"] }),
    withNode({ field: "project", op: "is", values: Array.from({ length: 33 }, (_, i) => String(i)) }),
  ])
    expect(ItemQueryDefinition.safeParse(invalid).success).toBe(false);
  for (const search of ["", "  ", "x".repeat(201), "a b c d e f g h i"])
    expect(ItemQueryRequest.safeParse({ definition, search }).success).toBe(false);
  expect(ItemQueryRequest.safeParse({ definition, extra: true }).success).toBe(false);
});

test.each(["is", "isNot"])("waiting accepts %s with no operand", (op) => {
  const definition = withNode({ field: "waiting", op });
  expect(ItemQueryDefinition.parse(definition)).toEqual(definition);
});

test("the newest field anywhere in the tree determines its minimum version", () => {
  const nested = (node: ItemQueryNode) => ({ all: [pub, { not: { any: [pub, node] } }] });
  const old = nested({ field: "waiting", op: "is" });
  const current = nested({ field: "updated", op: "inLast", days: 7 });
  expect(ItemQueryDefinition.parse(withNode(old, 1)).version).toBe(1);
  expect(ItemQueryDefinition.parse(withNode(old, 2)).version).toBe(2);
  expect(ItemQueryDefinition.safeParse(withNode(current, 1)).success).toBe(false);
  expect(ItemQueryDefinition.parse(withNode(current, 2)).version).toBe(2);
});

test.each(["is", "isNot"])("lifecycle and repository filters accept %s", (op) => {
  for (const where of [
    { field: "state", op, values: ["open", "approved", "settled"] },
    { field: "snoozed", op },
    { field: "pinned", op },
    { field: "branch", op, values: ["main", "release"] },
    { field: "repository", op, values: ["a".repeat(64)] },
  ]) {
    expect(ItemQueryDefinition.safeParse(withNode(where, 1)).success).toBe(false);
    expect(ItemQueryDefinition.parse(withNode(where, 2)).where).toEqual(where);
  }
});

test.each(["updated", "created"])("%s accepts only the operand for its time operator", (field) => {
  const at = "2026-02-01T12:00:00.123Z";
  for (const op of ["inLast", "notInLast"]) {
    for (const days of [1, 3650]) {
      const where = { field, op, days };
      expect(ItemQueryDefinition.safeParse(withNode(where, 1)).success).toBe(false);
      expect(ItemQueryDefinition.parse(withNode(where, 2)).where).toEqual(where);
    }
    for (const operand of [{}, { days: 0 }, { days: 3651 }, { days: 1.5 }, { days: 1, at }, { at }])
      expect(ItemQueryDefinition.safeParse(withNode({ field, op, ...operand }, 2)).success).toBe(false);
  }
  for (const op of ["before", "after"]) {
    expect(ItemQueryDefinition.parse(withNode({ field, op, at }, 2)).where).toEqual({ field, op, at });
    for (const operand of [
      {},
      { at: "today" },
      { at: "2026-02-01T12:00:00.123+01:00" },
      { at: "2026-02-01T12:00:00.1235Z" },
      { at: "2026-02-01T12:00:00.12Z" },
      { at: "2026-02-01T12:00:00Z" },
      { days: 1 },
      { at, days: 1 },
    ])
      expect(ItemQueryDefinition.safeParse(withNode({ field, op, ...operand }, 2)).success).toBe(false);
  }
});

test("new fields reject extra keys and invalid values", () => {
  for (const where of [
    { field: "pinned", op: "is", values: [] },
    { field: "snoozed", op: "isNot", extra: false },
    { field: "state", op: "is", values: [] },
    { field: "repository", op: "is", values: ["Parcel"] },
    { field: "branch", op: "is" },
    { field: "branch", op: "is", values: [""] },
    { field: "branch", op: "is", values: [null] },
    { field: "branch", op: "is", values: ["a".repeat(LIMITS.pathChars + 1)] },
    { field: "branch", op: "is", values: Array.from({ length: LIMITS.itemQueryValues + 1 }, (_, i) => String(i)) },
  ])
    expect(ItemQueryDefinition.safeParse(withNode(where, 2)).success).toBe(false);
});

test("measures the compact UTF-8 bytes before trimming text", () => {
  const values = Array.from({ length: 21 }, (_, i) => String(i) + "é".repeat(188));
  values.push("");
  const input = withNode({ field: "project", op: "is", values });
  const byteLength = () => new TextEncoder().encode(JSON.stringify(input)).length;
  values[21] = "x".repeat(LIMITS.itemQueryBytes - byteLength());
  expect(byteLength()).toBe(8192);
  expect(ItemQueryDefinition.safeParse(input).success).toBe(true);
  values[0] += "x";
  expect(ItemQueryDefinition.safeParse(input).success).toBe(false);
});

test("counts all nodes below negation and bounds depth before recursive parsing", () => {
  const nested = (levels: number) => {
    let node: ItemQueryNode = pub;
    for (let i = 1; i < levels; i++) node = { not: node };
    return withNode(node);
  };
  for (const [levels, ok] of [
    [4, true],
    [5, false],
    [10_000, false],
  ] as const) {
    expect(withinItemQueryLimits(nested(levels))).toBe(ok);
    expect(ItemQueryDefinition.safeParse(nested(levels)).success).toBe(ok);
  }
  for (const count of [32, 33]) {
    const flat = withNode({ all: Array(count - 1).fill(pub) });
    const underNot = withNode({ not: { any: Array(count - 2).fill(pub) } });
    for (const input of [flat, underNot]) expect(ItemQueryDefinition.safeParse(input).success).toBe(count === 32);
  }
});
