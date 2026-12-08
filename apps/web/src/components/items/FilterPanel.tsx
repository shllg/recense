import { DoneQuery, type ItemQueryDefinition, LIMITS } from "@recense/contract";
import { type ReactNode, useState } from "react";
import {
  type EditableField,
  type FilterChoices,
  fieldLabels,
  type ItemCondition,
  pickerChoices,
  toggleValue,
  valueCondition,
} from "../../lib/item-filters.ts";
import { useLayout } from "../../lib/layout.ts";
import { Button } from "../ui/Button.tsx";
import { Checkbox } from "../ui/Checkbox.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { AnchoredMenu } from "../ui/Menu.tsx";
import type { MenuOrigin } from "../ui/menu-origin.ts";
import { RadioGroup } from "../ui/RadioGroup.tsx";
import { Sheet } from "../ui/Sheet.tsx";
import { TextField } from "../ui/TextField.tsx";

export type PanelAnchor = { opener: HTMLButtonElement; rect: DOMRect; origin: MenuOrigin };
type PanelProps = PanelAnchor & { title: string | { text: string; content: ReactNode }; close: () => void };
export function FilterPanel({
  title,
  placement,
  rect,
  origin,
  opener,
  close,
  actions,
  children,
}: PanelProps & { placement?: "picker" | "panel"; actions: ReactNode; children: ReactNode }) {
  const onOpenChange = (open: boolean) => {
    if (!open) close();
  };
  const layout = useLayout();
  const label = typeof title === "string" ? title : title.text;
  const heading = typeof title === "string" ? title : title.content;
  if (placement === "picker")
    return (
      <AnchoredMenu
        label={label}
        open
        anchor={rect}
        onOpenChange={onOpenChange}
        focusFirstItem
        returnFocus={() => opener}
      >
        {/* Form controls own their keys; the surrounding menu would consume Tab and typed letters. */}
        <form
          aria-label={label}
          onSubmit={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if (event.key !== "Escape") event.stopPropagation();
          }}
          className="w-[min(18rem,80vw)] p-2"
        >
          <h2 className="mb-2 text-14 font-semibold">{heading}</h2>
          {children}
          <div className="mt-3 flex justify-end gap-2">{actions}</div>
        </form>
      </AnchoredMenu>
    );
  return layout === "phone" ? (
    <Sheet side="bottom" open title={heading} footer={actions} onOpenChange={onOpenChange} returnFocus={() => opener}>
      {children}
    </Sheet>
  ) : (
    <Dialog
      open
      title={heading}
      origin={origin}
      description={null}
      actions={actions}
      returnFocus={{ current: opener }}
      preferReturnFocus
      onOpenChange={onOpenChange}
      contentClassName="w-[min(21rem,92%)]"
    >
      {children}
    </Dialog>
  );
}

const sortOptions = [
  { value: "updated", label: "Recently updated" },
  { value: "created", label: "Recently created" },
];
export const operators = [
  { value: "is", label: "is" },
  { value: "isNot", label: "is not" },
];

export function SortPanel({
  definition,
  apply,
  ...panel
}: PanelProps & {
  definition: ItemQueryDefinition;
  apply: (next: ItemQueryDefinition) => void;
}) {
  const [sort, setSort] = useState(definition.sort);
  const [limit, setLimit] = useState(definition.limit?.toString() ?? "");
  const number = limit ? Number(limit) : null;
  const valid = number === null || (Number.isInteger(number) && number >= 1 && number <= LIMITS.itemQueryMaxItems);
  return (
    <FilterPanel
      {...panel}
      actions={
        <>
          <Button onClick={panel.close}>Cancel</Button>
          <Button variant="primary" disabled={!valid} onClick={() => apply({ ...definition, sort, limit: number })}>
            Apply
          </Button>
        </>
      }
    >
      <RadioGroup
        label="Sort by"
        variant="plain"
        options={sortOptions}
        value={sort}
        onChange={(v) => setSort(v === "created" ? v : "updated")}
      />
      <TextField
        className="mt-4"
        label="Maximum items"
        type="number"
        placeholder="No limit"
        min={1}
        max={LIMITS.itemQueryMaxItems}
        value={limit}
        error={valid ? undefined : `Use a whole number from 1 to ${LIMITS.itemQueryMaxItems}.`}
        onChange={(event) => setLimit(event.target.value)}
      />
    </FilterPanel>
  );
}

export function ConditionPanel({
  field,
  condition,
  choices,
  apply,
  remove,
  ...panel
}: PanelProps & {
  field: EditableField;
  condition?: ItemCondition;
  choices: FilterChoices;
  apply: (node: ItemCondition) => void;
  remove?: () => void;
}) {
  const layout = useLayout();
  const [op, setOp] = useState<"is" | "isNot">(condition?.op === "isNot" ? "isNot" : "is");
  const [values, setValues] = useState<string[]>(condition && "values" in condition ? condition.values : []);
  const [input, setInput] = useState(condition?.field === "text" ? condition.value : "");
  const node: ItemCondition =
    field === "text" ? { field, op: "matches", value: input.trim() } : valueCondition(field, op, values);
  const valid =
    node.field === "text"
      ? DoneQuery.shape.q.safeParse(node.value).success
      : values.length > 0 && values.length <= LIMITS.itemQueryValues;
  const choose = `Choose a ${field}`;
  const find = `Find a ${field}`;
  return (
    <FilterPanel
      {...panel}
      placement={!condition || (field === "text" && layout !== "phone") ? "picker" : "panel"}
      actions={
        <>
          <Button onClick={panel.close}>Cancel</Button>
          {(condition || field === "text") && (
            <Button variant="primary" disabled={!valid} onClick={() => apply(node)}>
              {condition ? "Apply" : "Add"}
            </Button>
          )}
        </>
      }
    >
      {field === "text" ? (
        <TextField
          label={fieldLabels.text}
          value={input}
          maxLength={LIMITS.doneQueryChars}
          data-autofocus
          onChange={(event) => setInput(event.target.value)}
        />
      ) : (
        <>
          {condition && (
            <RadioGroup
              label="Operator"
              options={operators}
              variant="plain"
              value={op}
              onChange={(v) => setOp(v === "isNot" ? v : "is")}
            />
          )}
          {condition && <p className="mt-3 mb-2 text-13 font-medium">{choose}</p>}
          <TextField
            type="search"
            aria-label={find}
            placeholder={find}
            value={input}
            data-autofocus
            onChange={(event) => setInput(event.target.value)}
          />
          <div className="mt-2 flex max-h-[35dvh] flex-col overflow-y-auto">
            {pickerChoices(field, values, choices)
              .filter((choice) => choice.name.toLocaleLowerCase().includes(input.trim().toLocaleLowerCase()))
              .map(({ id, name }) =>
                condition ? (
                  <Checkbox
                    key={id}
                    label={<bdi>{name}</bdi>}
                    checked={values.includes(id)}
                    className="items-center py-2 [@media(pointer:coarse)]:min-h-11"
                    onChange={() => setValues(toggleValue(values, id))}
                  />
                ) : (
                  <Button
                    key={id}
                    variant="ghost"
                    className="justify-start [@media(pointer:coarse)]:min-h-11"
                    onClick={() => apply(valueCondition(field, op, [id]))}
                  >
                    <bdi>{name}</bdi>
                  </Button>
                ),
              )}
          </div>
        </>
      )}
      {remove && (
        <Button variant="ghost" onClick={remove}>
          Remove filter
        </Button>
      )}
    </FilterPanel>
  );
}
