import { expect, test } from "vitest";
import { ItemQueryDefinition, type ItemQueryNode, ItemQueryRequest, withinItemQueryLimits } from "./items.ts";
import { LIMITS } from "./limits.ts";

const definition = { version: 1, sort: "updated", limit: null } as const;
const pub = { field: "kind", op: "is", values: ["publish"] } satisfies ItemQueryNode;
const withNode = (where: unknown) => ({ ...definition, where });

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
    { ...definition, version: 2 },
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
