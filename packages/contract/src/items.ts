import { z } from "zod";
import { fuzzyQueryWords } from "./fuzzy-match.ts";
import { LIMITS } from "./limits.ts";
import { InboxItem } from "./views.ts";

export const ItemKindKey = InboxItem.shape.kind;
export type ItemKindKey = z.infer<typeof ItemKindKey>;

export const ItemKindInfo = z.object({
  key: ItemKindKey,
  label: z.string(),
  pluralLabel: z.string(),
  icon: z.string(),
  capabilities: z.object({ approve: z.boolean(), diff: z.boolean(), send: z.boolean() }),
});
export type ItemKindInfo = z.infer<typeof ItemKindInfo>;

export const ITEM_KINDS = [
  {
    key: "review",
    label: "Review",
    pluralLabel: "Reviews",
    icon: "file-diff",
    capabilities: { approve: true, diff: true, send: true },
  },
  {
    key: "publish",
    label: "Pub",
    pluralLabel: "Pubs",
    icon: "file-text",
    capabilities: { approve: true, diff: false, send: true },
  },
] as const satisfies readonly ItemKindInfo[];

export function itemKind(key: ItemKindKey) {
  return key === "review" ? ITEM_KINDS[0] : ITEM_KINDS[1];
}

export const ItemKindList = z.object({ kinds: z.array(ItemKindInfo) });
export type ItemKindList = z.infer<typeof ItemKindList>;

const queryText = z
  .string()
  .max(LIMITS.doneQueryChars)
  .trim()
  .min(1)
  .refine((value) => fuzzyQueryWords(value).length <= LIMITS.doneQueryWords);
const op = z.enum(["is", "isNot"]);
const values = <T extends z.ZodType<string>>(schema: T) =>
  z
    .array(schema)
    .min(1)
    .max(LIMITS.itemQueryValues)
    .refine((entries) => new Set(entries).size === entries.length);
const ids = values(z.uuid());

const condition = z.discriminatedUnion("field", [
  z.strictObject({ field: z.literal("kind"), op, values: values(ItemKindKey) }),
  z.strictObject({ field: z.literal("tag"), op, values: ids }),
  z.strictObject({ field: z.literal("group"), op, values: ids }),
  z.strictObject({ field: z.literal("machine"), op, values: ids }),
  z.strictObject({ field: z.literal("project"), op, values: values(z.string().min(1).max(LIMITS.titleChars)) }),
  z.strictObject({ field: z.literal("text"), op: z.literal("matches"), value: queryText }),
]);

export type ItemQueryNode =
  | z.infer<typeof condition>
  | { all: ItemQueryNode[] }
  | { any: ItemQueryNode[] }
  | { not: ItemQueryNode };
const itemQueryNode: z.ZodType<ItemQueryNode> = z.lazy(() => {
  const children = z.array(itemQueryNode).min(1).max(LIMITS.itemQueryNodes);
  return z.union([
    condition,
    z.strictObject({ all: children }),
    z.strictObject({ any: children }),
    z.strictObject({ not: itemQueryNode }),
  ]);
});

const encoder = new TextEncoder();

// Measure compact JSON without serializing an unbounded container, including unknown keys.
function fitsByteLimit(value: unknown): boolean {
  const pending: unknown[] = [value];
  let bytes = 0;
  while (pending.length) {
    const next = pending.pop();
    if (Array.isArray(next)) {
      bytes += 2 + Math.max(0, next.length - 1);
      if (bytes > LIMITS.itemQueryBytes) return false;
      for (const entry of next) pending.push(entry);
    } else if (next !== null && typeof next === "object") {
      const entries = Object.entries(next);
      bytes += 2 + Math.max(0, entries.length - 1) + entries.length;
      for (const [key, entry] of entries) {
        if (key.length + bytes > LIMITS.itemQueryBytes) return false;
        bytes += encoder.encode(JSON.stringify(key)).length;
        pending.push(entry);
      }
    } else {
      if (typeof next === "string" && next.length + bytes > LIMITS.itemQueryBytes) return false;
      if (next !== null && !["string", "boolean", "number"].includes(typeof next)) return false;
      bytes += encoder.encode(JSON.stringify(next)).length;
    }
    if (bytes > LIMITS.itemQueryBytes) return false;
  }
  return true;
}

/** Check the raw definition before allowing the recursive schema to visit it. */
export function withinItemQueryLimits(definition: unknown): boolean {
  if (!definition || typeof definition !== "object") return false;
  const nodes = "where" in definition ? [{ node: definition.where, depth: 1 }] : [];
  let count = nodes.length;
  while (nodes.length) {
    const current = nodes.pop();
    if (!current) break;
    const { node, depth } = current;
    if (depth > LIMITS.itemQueryDepth) return false;
    if (!node || typeof node !== "object") continue;
    for (const group of ["all", "any"] as const) {
      const children = (node as Record<string, unknown>)[group];
      if (!Array.isArray(children)) continue;
      count += children.length;
      if (count > LIMITS.itemQueryNodes) return false;
      for (const child of children) nodes.push({ node: child, depth: depth + 1 });
    }
    if ("not" in node) {
      if (++count > LIMITS.itemQueryNodes) return false;
      nodes.push({ node: node.not, depth: depth + 1 });
    }
  }
  return fitsByteLimit(definition);
}

export const ItemQueryDefinition = z
  .unknown()
  .refine(withinItemQueryLimits)
  .pipe(
    z.strictObject({
      version: z.literal(1),
      where: itemQueryNode.optional(),
      sort: z.enum(["updated", "created"]),
      limit: z.int().min(1).max(LIMITS.itemQueryMaxItems).nullable(),
    }),
  );
export type ItemQueryDefinition = z.infer<typeof ItemQueryDefinition>;

// Canonical epoch milliseconds within the Date range, a dot, then a UUID.
export const ItemQueryCursor = z
  .string()
  .max(80)
  .refine((cursor) => {
    const [time, id, ...extra] = cursor.split(".");
    const at = Number(time);
    return (
      String(at) === time &&
      Number.isInteger(at) &&
      Math.abs(at) <= 8_640_000_000_000_000 &&
      extra.length === 0 &&
      z.uuid().safeParse(id).success
    );
  });
export const ItemQueryRequest = z.strictObject({
  definition: ItemQueryDefinition,
  search: queryText.optional(),
  cursor: ItemQueryCursor.optional(),
});
export type ItemQueryRequest = z.infer<typeof ItemQueryRequest>;

export const ItemQueryResult = z.object({
  items: z.array(InboxItem).max(LIMITS.itemQueryPage),
  total: z.int().nonnegative(),
  nextCursor: ItemQueryCursor.nullable(),
  nextChangeAt: z.iso.datetime().nullable(),
  serverTime: z.iso.datetime(),
  machines: z.array(InboxItem.shape.origin),
  projects: z.array(z.string()),
});
export type ItemQueryResult = z.infer<typeof ItemQueryResult>;
