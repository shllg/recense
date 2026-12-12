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
export type Choice = { id: string; name: string; key?: string };

const minRepoKeyLength = 7;

function sharedPrefixLength(id: string, neighbor = "") {
  let length = 0;
  while (length < id.length && id[length] === neighbor[length]) length++;
  return length;
}

function namedRepositories(node?: ItemQueryNode): string[] {
  if (!node) return [];
  if ("field" in node) return node.field === "repository" ? node.values : [];
  if ("not" in node) return namedRepositories(node.not);
  return ("all" in node ? node.all : node.any).flatMap(namedRepositories);
}

function shortestRepositoryKeys(repositories: readonly Choice[], referencedIds: Iterable<string>) {
  const missing = new Set(referencedIds);
  for (const { id } of repositories) missing.delete(id);
  const ids = [...repositories.map(({ id }) => id), ...missing].sort();
  // In sorted order, one of the two neighbors shares the longest prefix.
  return new Map(
    ids.map((id, i) => {
      const shared = Math.max(sharedPrefixLength(id, ids[i - 1]), sharedPrefixLength(id, ids[i + 1]));
      return [id, id.slice(0, Math.max(minRepoKeyLength, shared + 1))];
    }),
  );
}

export function repositoryChoices(repositories: readonly Choice[] | undefined, where?: ItemQueryNode) {
  const repositoryKeys = shortestRepositoryKeys(repositories ?? [], namedRepositories(where));
  return {
    repository: repositories?.map(({ id, name }) => ({ id, name, key: repositoryKeys.get(id) })),
    repositoryKeys,
  };
}

export function choiceText(name: string, key?: string) {
  return key ? `${name}, key ${key}` : name;
}

type ValueCondition = Extract<ItemCondition, { values: string[] }>;
export type ValueField = ValueCondition["field"];
export type TimeCondition = Extract<ItemCondition, { field: "updated" | "created" }>;
export type FilterChoices = Record<Exclude<ValueField, "tag" | "repository">, readonly Choice[]> & {
  tag: readonly Choice[] | undefined;
  repository: readonly Choice[] | undefined;
  repositoryKeys: ReadonlyMap<string, string>;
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

function missingChoice(field: ValueField, id: string, choices: FilterChoices): Choice {
  if (field === "repository")
    return { id, name: choices.repository ? "a removed repository" : "…", key: choices.repositoryKeys.get(id) };
  if (field === "tag") return { id, name: choices.tag ? "Deleted tag" : "…" };
  return { id, name: field === "project" || field === "kind" || field === "branch" ? id : `a removed ${field}` };
}

export type LabelPart = string | { value: string; key?: string };

export function filterValues(
  node: ValueCondition | Extract<ItemCondition, { field: "text" }>,
  choices: FilterChoices,
): LabelPart[] {
  if (node.field === "text") return [{ value: node.value }];
  return node.values.flatMap((id, index) => {
    const choice = choices[node.field]?.find((item) => item.id === id) ?? missingChoice(node.field, id, choices);
    const part = { value: choice.name, key: choice.key };
    return index === 0 ? [part] : [" or ", part];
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

export function valueCondition(field: ValueField, op: "is" | "isNot", values: string[]): ItemCondition {
  if (field === "kind") return { field, op, values: values.map((value) => ItemKindKey.parse(value)) };
  if (field === "state") return { field, op, values: values.map((value) => ReviewState.parse(value)) };
  return { field, op, values };
}

/** Keep selected entries available to uncheck even after a source disappears. */
export function pickerChoices(field: ValueField, values: readonly string[], choices: FilterChoices): readonly Choice[] {
  const options = choices[field] ?? [];
  const missing = values.filter((id) => !options.some((option) => option.id === id));
  const entries = [...options, ...missing.map((id) => missingChoice(field, id, choices))];
  if (field === "repository" && values.some((id) => !choices.repositoryKeys.has(id))) {
    const keys = shortestRepositoryKeys(options, [...choices.repositoryKeys.keys(), ...values]);
    return entries.map((entry) => ({ ...entry, key: keys.get(entry.id) }));
  }
  return entries;
}

export function toggleValue(values: readonly string[], id: string) {
  return values.includes(id) ? values.filter((value) => value !== id) : [...values, id];
}
