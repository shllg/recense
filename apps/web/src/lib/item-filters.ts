import {
  ItemKindKey,
  ItemQueryDefinition,
  type ItemQueryNode,
  LIMITS,
  ReviewState,
  requiredItemQueryVersion,
} from "@recense/contract";
import { plural } from "./count.ts";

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
  "state",
  "waiting",
  "snoozed",
  "pinned",
  "branch",
  "repository",
  "updated",
  "created",
] as const satisfies readonly ItemField[];
export type EditableField = (typeof editableFields)[number];
export type Choice = { id: string; name: string };

export function repositoryChoices(repositories: readonly Choice[] = []): Choice[] {
  const choices = repositories.map((repo) => ({ repo, label: repo.name, prefixLength: 0 }));
  while (true) {
    const groups = new Map<string, typeof choices>();
    for (const choice of choices) {
      const key = choice.label
        .normalize("NFC")
        .replace(/[\p{DI}\p{Cf}]/gu, "")
        .replace(/\s+/gu, " ")
        .trim()
        .toLowerCase();
      const group = groups.get(key);
      if (group) group.push(choice);
      else groups.set(key, [choice]);
    }
    if (groups.size === choices.length) break;

    // A longer prefix can collide with another plain name, so regroup all labels on the next pass.
    let lengthened = false;
    for (const group of groups.values()) {
      if (group.length === 1) continue;
      for (const choice of group) {
        const { id, name } = choice.repo;
        if (choice.prefixLength === id.length) continue;
        choice.prefixLength = Math.min(id.length, Math.max(7, choice.prefixLength + 1));
        choice.label = `${name} · ${id.slice(0, choice.prefixLength)}`;
        lengthened = true;
      }
    }
    if (!lengthened) break;
  }
  return choices.map(({ repo, label }) => ({ id: repo.id, name: label }));
}

type ValueCondition = Extract<ItemCondition, { values: string[] }>;
export type TimeCondition = Extract<ItemCondition, { field: "updated" | "created" }>;
export type FilterChoices = Record<Exclude<ValueCondition["field"], "tag">, readonly Choice[]> & {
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
  state: "State",
  pinned: "Pinned",
  snoozed: "Snoozed",
  branch: "Branch",
  repository: "Repository",
  updated: "Updated",
  created: "Created",
} satisfies Record<ItemField, string>;

export const stateChoices = [
  { id: "open", name: "Open" },
  { id: "approved", name: "Approved" },
  { id: "settled", name: "Retired" },
] as const;

export function isYesNoField(field: ItemField) {
  return field === "waiting" || field === "snoozed" || field === "pinned";
}

export function isTimeField(field: ItemField) {
  return field === "updated" || field === "created";
}

export function conditions({ where }: ItemQueryDefinition) {
  return where && "all" in where ? where.all : where ? [where] : [];
}

export function withConditions(
  { where: _where, ...definition }: ItemQueryDefinition,
  nodes: ItemQueryNode[],
): ItemQueryDefinition {
  const where = nodes.length > 1 ? { all: nodes } : nodes[0];
  return { ...definition, version: requiredItemQueryVersion(where), ...(where && { where }) };
}

export function valueName(field: keyof FilterChoices, value: string, choices: FilterChoices) {
  const choice = choices[field]?.find((item) => item.id === value);
  if (choice) return choice.name;
  if (field === "tag") return choices.tag ? "Deleted tag" : "…";
  return field === "project" || field === "kind" || field === "branch" ? value : `a removed ${field}`;
}

export type LabelPart = string | { value: string };

export function filterValues(
  node: ValueCondition | Extract<ItemCondition, { field: "text" }>,
  choices: FilterChoices,
): LabelPart[] {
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
  const field = fieldLabels[node.field];
  if ("days" in node) {
    const op = node.op === "inLast" ? "in the last" : "not in the last";
    return [`${field} ${op} ${node.days} ${plural(node.days, "day")}`];
  }
  if ("at" in node) {
    const date = new Date(node.at);
    const midnight = !(date.getHours() || date.getMinutes() || date.getSeconds() || date.getMilliseconds());
    const label = midnight
      ? date.toLocaleDateString()
      : date.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
    return [`${field} ${node.op} ${label}`];
  }
  if (!("values" in node) && node.field !== "text") return [`${field} is ${node.op === "is" ? "yes" : "no"}`];
  const prefix =
    node.field === "text" ? "Text matches" : `${fieldLabels[node.field]} ${node.op === "is" ? "is" : "is not"}`;
  return [`${prefix} `, ...filterValues(node, choices)];
}

export function valueCondition(field: keyof FilterChoices, op: "is" | "isNot", values: string[]): ItemCondition {
  if (field === "kind") return { field, op, values: values.map((value) => ItemKindKey.parse(value)) };
  if (field === "state") return { field, op, values: values.map((value) => ReviewState.parse(value)) };
  return { field, op, values };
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
