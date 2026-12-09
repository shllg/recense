import { ItemKindKey, ItemQueryDefinition, type ItemQueryNode, LIMITS } from "@recense/contract";

export function decodeItemFilters(hash: string): { definition: ItemQueryDefinition; revision?: number } | null {
  // Bound both the encoded definition and the optional safe-integer revision before decoding.
  const maxEncoded = Math.ceil((LIMITS.itemQueryBytes * 4) / 3);
  if (hash.length > "filters=&revision=".length + maxEncoded + 16) return null;
  const match = /^filters=([a-zA-Z0-9_-]+)(?:&revision=([1-9][0-9]{0,15}))?$/.exec(hash);
  const encoded = match?.[1];
  if (!encoded || encoded.length > maxEncoded) return null;
  const revision = match[2] === undefined ? undefined : Number(match[2]);
  if (revision !== undefined && !Number.isSafeInteger(revision)) return null;
  try {
    const bytes = Uint8Array.from(atob(encoded.replaceAll("-", "+").replaceAll("_", "/")), (char) =>
      char.charCodeAt(0),
    );
    const json = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const definition = ItemQueryDefinition.safeParse(JSON.parse(json)).data;
    return definition ? { definition, revision } : null;
  } catch {
    return null;
  }
}

export type ItemCondition = Extract<ItemQueryNode, { field: string }>;
export type ItemField = ItemCondition["field"];
export const editableFields = [
  "kind",
  "tag",
  "group",
  "machine",
  "project",
  "text",
] as const satisfies readonly ItemField[];
export type EditableField = (typeof editableFields)[number];
export type Choice = { id: string; name: string };
export type FilterChoices = Record<Exclude<ItemField, "text" | "waiting" | "tag">, readonly Choice[]> & {
  tag: readonly Choice[] | undefined;
};

export const fieldLabels = {
  kind: "Kind",
  tag: "Tag",
  group: "Group",
  machine: "Machine",
  project: "Project",
  text: "Text matches",
  waiting: "Agent waiting",
} satisfies Record<ItemField, string>;

export function conditions({ where }: ItemQueryDefinition) {
  return where && "all" in where ? where.all : where ? [where] : [];
}

export function withConditions(
  { where: _where, ...definition }: ItemQueryDefinition,
  nodes: ItemQueryNode[],
): ItemQueryDefinition {
  const where = nodes.length > 1 ? { all: nodes } : nodes[0];
  return where ? { ...definition, where } : definition;
}

export function valueName(field: keyof FilterChoices, value: string, choices: FilterChoices) {
  const choice = choices[field]?.find((item) => item.id === value);
  if (choice) return choice.name;
  if (field === "tag") return choices.tag ? "Deleted tag" : "…";
  return field === "project" || field === "kind" ? value : `a removed ${field}`;
}

export type LabelPart = string | { value: string };

export function filterValues(node: ItemCondition, choices: FilterChoices): LabelPart[] {
  if (node.field === "waiting") return [];
  if (node.field === "text") return [{ value: node.value }];
  return node.values.flatMap((id, index) => {
    const name = { value: valueName(node.field, id, choices) };
    return index === 0 ? [name] : [" or ", name];
  });
}

export function filterLabel(node: ItemQueryNode, choices: FilterChoices): LabelPart[] {
  if ("not" in node) return ["Not (", ...filterLabel(node.not, choices), ")"];
  if ("all" in node || "any" in node) {
    const children = "all" in node ? node.all : node.any;
    const join = "all" in node ? " and " : " or ";
    return ["(", ...children.flatMap((child, index) => [index === 0 ? "" : join, ...filterLabel(child, choices)]), ")"];
  }
  if (node.field === "waiting") return [node.op === "is" ? fieldLabels.waiting : "Agent not waiting"];
  const prefix =
    node.field === "text" ? "Text matches" : `${fieldLabels[node.field]} ${node.op === "is" ? "is" : "is not"}`;
  return [`${prefix} `, ...filterValues(node, choices)];
}

export function valueCondition(field: keyof FilterChoices, op: "is" | "isNot", values: string[]): ItemCondition {
  return field === "kind"
    ? { field, op, values: values.map((value) => ItemKindKey.parse(value)) }
    : { field, op, values };
}

/** Keep selected entries available to uncheck even after a source disappears. */
export function pickerChoices(
  field: keyof FilterChoices,
  values: readonly string[],
  choices: FilterChoices,
): readonly Choice[] {
  const options = choices[field] ?? [];
  const missing = values.filter((id) => !options.some((option) => option.id === id));
  return [...options, ...missing.map((id) => ({ id, name: valueName(field, id, choices) }))];
}

export function toggleValue(values: readonly string[], id: string) {
  return values.includes(id) ? values.filter((value) => value !== id) : [...values, id];
}
