import { ItemQueryDefinition, type ItemQueryNode, LIMITS } from "@recense/contract";
import { hashKey } from "@tanstack/react-query";
import { ChevronDown, Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import {
  choiceText,
  conditions,
  type EditableField,
  editableFields,
  type FilterChoices,
  fieldLabels,
  filterLabel,
  filterValues,
  type ItemCondition,
  isTimeField,
  isYesNoField,
  pickerChoices,
  toggleValue,
  valueCondition,
  withConditions,
} from "../../lib/item-filters.ts";
import { referencesTag, replaceTag } from "../../lib/item-views.ts";
import { useLayout } from "../../lib/layout.ts";
import { Button } from "../ui/Button.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { AnchoredMenu, Menu, type MenuItem } from "../ui/Menu.tsx";
import type { MenuOrigin } from "../ui/menu-origin.ts";
import { useToast } from "../ui/Toast.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { ChoiceName } from "./ChoiceName.tsx";
import { ConditionPanel, FilterPanel, operators, type PanelAnchor, SortPanel, yesNo } from "./FilterPanel.tsx";
import { describeLabel } from "./filter-label.tsx";

function anchor(opener: HTMLButtonElement, origin?: MenuOrigin): PanelAnchor {
  const rect = opener.getBoundingClientRect();
  const { left, bottom, right } = rect;
  return {
    opener,
    rect,
    origin: origin ?? { rect: { left, right, bottom: bottom + 4, top: bottom + 4 }, align: "start", side: "bottom" },
  };
}

type Panel =
  | { kind: "fields" }
  | (PanelAnchor &
      (
        | { kind: "sort" }
        | { kind: "replaceTag"; index: number; deleted: string }
        | { kind: "add"; field: EditableField }
        | { kind: "edit" | "menu"; index: number }
      ));

export function ItemFilters({
  definition,
  choices,
  deletedTag,
  change,
}: {
  definition: ItemQueryDefinition;
  choices: FilterChoices;
  deletedTag?: string;
  change: (next: ItemQueryDefinition) => Promise<void>;
}) {
  const toast = useToast();
  const phone = useLayout() === "phone";
  const [panel, setPanel] = useState<Panel | null>(null);
  const base = hashKey([definition]);
  const [previousBase, setPreviousBase] = useState(base);
  if (previousBase !== base) {
    setPreviousBase(base);
    setPanel(null);
  }
  const add = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const nodes = conditions(definition);
  const close = () => setPanel(null);
  const replace = (index: number, node: ItemQueryNode) =>
    withConditions(
      definition,
      nodes.map((old, i) => (i === index ? node : old)),
    );
  const remove = async (index: number) => {
    close();
    await change(
      withConditions(
        definition,
        nodes.filter((_, i) => i !== index),
      ),
    );
    (row.current?.querySelector<HTMLButtonElement>(`[data-item-chip="${index}"]`) ?? add.current)?.focus();
  };
  const apply = (next: ItemQueryDefinition) => {
    if (!ItemQueryDefinition.safeParse(next).success) {
      toast.show({ tone: "danger", title: "This filter exceeds the query limits." });
      return;
    }
    close();
    void change(next);
  };
  const editNode = panel?.kind === "edit" ? nodes[panel.index] : undefined;
  const editCondition = editNode && "field" in editNode ? editNode : undefined;
  const field = panel?.kind === "add" ? panel.field : editCondition?.field;
  const update = (node: ItemCondition) =>
    panel?.kind === "edit" ? replace(panel.index, node) : withConditions(definition, [...nodes, node]);

  function chipMenu(node: ItemQueryNode, index: number): MenuItem[] {
    const removeItem = { label: "Remove filter", onSelect: () => void remove(index) };
    if ("field" in node && isYesNoField(node.field)) {
      const { field } = node;
      return [
        {
          radioGroup: {
            label: fieldLabels[field],
            value: node.op,
            items: yesNo,
            onValueChange: (value) => apply(replace(index, { field, op: value === "isNot" ? value : "is" })),
          },
        },
        { separator: true },
        removeItem,
      ];
    }
    if (!("values" in node)) return [removeItem];
    const select = (op: "is" | "isNot", values: string[]) => replace(index, valueCondition(node.field, op, values));
    return [
      {
        radioGroup: {
          label: "Operator",
          value: node.op,
          items: operators,
          onValueChange: (op) => apply(select(op === "isNot" ? op : "is", node.values)),
        },
      },
      { heading: `Choose a ${node.field}` },
      ...pickerChoices(node.field, node.values, choices).map(({ id, name, key }) => {
        const toggled = toggleValue(node.values, id);
        const label = choiceText(name, key);
        return {
          label,
          asChild: true,
          children: (
            // biome-ignore lint/a11y/useAriaPropsSupportedByRole: The menu supplies the menuitemcheckbox role to its slotted child.
            <div aria-label={label}>
              <ChoiceName name={name} choiceKey={key} compact />
            </div>
          ),
          checked: node.values.some((value) => value === id),
          disabled: toggled.length === 0 || toggled.length > LIMITS.itemQueryValues,
          onSelect: () => apply(select(node.op, toggled)),
        };
      }),
      { separator: true },
      removeItem,
    ];
  }
  return (
    <>
      <div
        className="flex flex-wrap items-center gap-2 [@media(pointer:coarse)]:[&_button]:min-h-10 [@media(pointer:coarse)]:[&_button]:min-w-10"
        ref={row}
      >
        {nodes.length > 0 && (
          <div className="flex min-w-0 max-w-[calc(100%+0.75rem)] items-center gap-2 overflow-x-auto px-1.5 py-1 -mx-1.5 md:contents">
            {nodes.map((node, index) => {
              const parts = filterLabel(node, choices);
              const hasKey = parts.some((part) => typeof part !== "string" && part.key);
              const label = hasKey ? describeLabel(parts) : describeLabel(parts, true);
              const removeLabel = describeLabel(
                "values" in node || ("field" in node && node.field === "text")
                  ? [`Remove ${node.field} filter `, ...filterValues(node, choices)]
                  : ["Remove ", ...parts, " filter"],
              );
              const form =
                phone ||
                ("field" in node &&
                  (node.field === "text" ||
                    node.field === "branch" ||
                    node.field === "project" ||
                    isTimeField(node.field)));
              const chip = (
                <Button
                  size="sm"
                  variant="ghost"
                  iconRight={ChevronDown}
                  className={hasKey ? "h-auto min-h-7 py-1" : undefined}
                  data-item-chip={index}
                  data-editable-condition={"field" in node || undefined}
                  aria-label={label.text}
                  aria-haspopup={form ? "dialog" : "menu"}
                  aria-expanded={!!panel && "index" in panel && panel.index === index}
                  onClick={(event) => setPanel({ kind: form ? "edit" : "menu", index, ...anchor(event.currentTarget) })}
                >
                  <span
                    className={
                      hasKey ? "max-w-[13rem] whitespace-normal wrap-anywhere text-left" : "max-w-[13rem] truncate"
                    }
                  >
                    {label.content}
                  </span>
                </Button>
              );
              return (
                <div
                  // biome-ignore lint/suspicious/noArrayIndexKey: The definition can contain identical conditions; each position has its own opener.
                  key={index}
                  className="inline-flex shrink-0 items-center rounded-md border border-line-2 bg-surface"
                >
                  {chip}
                  {panel?.kind === "menu" && panel.index === index && (
                    <AnchoredMenu
                      label={label.text}
                      anchor={panel.rect}
                      open
                      items={chipMenu(node, index)}
                      onOpenChange={close}
                      focusFirstItem
                      returnFocus={() => panel.opener}
                    />
                  )}
                  <Tooltip content={<span className="[&_[translate=no]]:text-fg-inverse">{removeLabel.content}</span>}>
                    <IconButton
                      size="sm"
                      label={removeLabel.text}
                      tooltip={false}
                      icon={X}
                      onClick={() => void remove(index)}
                    />
                  </Tooltip>
                </div>
              );
            })}
          </div>
        )}
        <Menu
          open={panel?.kind === "fields"}
          onOpenChange={(open) =>
            setPanel((current) => (open ? { kind: "fields" } : current?.kind === "fields" ? null : current))
          }
          label="Add filter"
          align="left"
          triggerRef={add}
          trigger={
            <Button size="sm" icon={Plus} data-add-filter>
              Add filter
            </Button>
          }
          items={[
            { heading: "Add filter" },
            ...editableFields.map((field) => ({
              label: fieldLabels[field],
              opensDialog: true,
              onSelect: (origin?: MenuOrigin) => {
                if (add.current) setPanel({ kind: "add", field, ...anchor(add.current, origin) });
              },
            })),
          ]}
        />
        <Button
          size="sm"
          variant="ghost"
          aria-haspopup="dialog"
          onClick={(event) => setPanel({ kind: "sort", ...anchor(event.currentTarget) })}
        >
          Sort and limit…
        </Button>
      </div>
      {deletedTag && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-14">
          <p role="status">A tag used by this view was deleted.</p>
          <Button
            size="sm"
            aria-haspopup="dialog"
            onClick={() => {
              const index = nodes.findIndex((node) => referencesTag(node, (id) => id === deletedTag));
              const chip = row.current?.querySelector<HTMLButtonElement>(`[data-item-chip="${index}"]`);
              if (chip) setPanel({ kind: "replaceTag", deleted: deletedTag, index, ...anchor(chip) });
            }}
          >
            Replace tag…
          </Button>
        </div>
      )}
      {panel?.kind === "replaceTag" && panel.deleted === deletedTag && (
        <ConditionPanel
          {...panel}
          field="tag"
          choices={choices}
          title="Choose a tag"
          close={close}
          apply={(selection) => {
            const replacement = selection.field === "tag" && selection.values[0];
            const node = nodes[panel.index];
            if (node && replacement) apply(replace(panel.index, replaceTag(node, panel.deleted, replacement)));
          }}
        />
      )}
      {panel?.kind === "sort" && (
        <SortPanel {...panel} definition={definition} title="Sort and limit…" close={close} apply={apply} />
      )}
      {(panel?.kind === "edit" || panel?.kind === "add") && field && (
        <ConditionPanel
          {...panel}
          field={field}
          condition={editCondition}
          choices={choices}
          title={
            editNode
              ? describeLabel(filterLabel(editNode, choices))
              : field === "text" || isTimeField(field) || isYesNoField(field)
                ? fieldLabels[field]
                : `Choose a ${field}`
          }
          apply={(node) => apply(update(node))}
          close={close}
          remove={panel.kind === "edit" ? () => void remove(panel.index) : undefined}
        />
      )}
      {panel?.kind === "edit" && editNode && !field && (
        <FilterPanel
          {...panel}
          title={describeLabel(filterLabel(editNode, choices))}
          close={close}
          actions={<Button onClick={close}>Cancel</Button>}
        >
          <Button onClick={() => void remove(panel.index)}>Remove filter</Button>
        </FilterPanel>
      )}
    </>
  );
}
