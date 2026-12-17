import { DoneQuery, ItemBranchRequest, ItemProjectRequest, type ItemQueryDefinition, LIMITS } from "@recense/contract";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { itemBranchesQuery, itemProjectsQuery } from "../../api/queries.ts";
import {
  choiceText,
  type EditableField,
  type FilterChoices,
  fieldLabels,
  type ItemCondition,
  isTimeField,
  isYesNoField,
  pickerChoices,
  type TimeCondition,
  toggleValue,
  type ValueField,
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
import { ChoiceName } from "./ChoiceName.tsx";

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
  const heading =
    typeof title === "string" ? (
      title
    ) : (
      <>
        <span className="sr-only">{title.text}</span>
        <span aria-hidden="true">{title.content}</span>
      </>
    );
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
export const yesNo = [
  { value: "is", label: "Yes" },
  { value: "isNot", label: "No" },
] satisfies { value: "is" | "isNot"; label: string }[];

const timeOperators = [
  { value: "inLast", label: "In the last" },
  { value: "notInLast", label: "Not in the last" },
  { value: "before", label: "Before" },
  { value: "after", label: "After" },
] satisfies { value: TimeCondition["op"]; label: string }[];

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

type ConditionProps = PanelProps & {
  field: EditableField;
  condition?: ItemCondition;
  choices: FilterChoices;
  apply: (node: ItemCondition) => void;
  remove?: () => void;
};

function ConditionFrame({
  children,
  node,
  ...props
}: ConditionProps & {
  children: ReactNode;
  node?: ItemCondition | null;
}) {
  const layout = useLayout();
  const { field, condition, apply, remove } = props;
  const form = field === "text" || isTimeField(field);
  return (
    <FilterPanel
      {...props}
      placement={
        !condition || (layout !== "phone" && (form || field === "branch" || field === "project")) ? "picker" : "panel"
      }
      actions={
        <>
          <Button onClick={props.close}>Cancel</Button>
          {(condition || form) && (
            <Button variant="primary" disabled={!node} onClick={() => node && apply(node)}>
              {condition ? "Apply" : "Add"}
            </Button>
          )}
        </>
      }
    >
      {children}
      {remove && (
        <Button variant="ghost" onClick={remove}>
          Remove filter
        </Button>
      )}
    </FilterPanel>
  );
}

function YesNoPanel(props: ConditionProps & { field: "waiting" | "snoozed" | "pinned" }) {
  const { field, condition, apply } = props;
  const [op, setOp] = useState<"is" | "isNot">(condition?.op === "isNot" ? "isNot" : "is");
  return (
    <ConditionFrame {...props} node={{ field, op }}>
      {condition ? (
        <RadioGroup
          label={fieldLabels[field]}
          options={yesNo}
          variant="plain"
          value={op}
          onChange={(v) => setOp(v === "isNot" ? v : "is")}
        />
      ) : (
        <div className="flex flex-col">
          {yesNo.map(({ value, label }) => (
            <Button
              key={value}
              variant="ghost"
              className="justify-start [@media(pointer:coarse)]:min-h-11"
              data-autofocus={value === "is" || undefined}
              onClick={() => apply({ field, op: value })}
            >
              {label}
            </Button>
          ))}
        </div>
      )}
    </ConditionFrame>
  );
}

const pad = (part: number) => String(part).padStart(2, "0");

function localDateValue(date: Date) {
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function localInstant(date: string, time: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || (time && !/^\d{2}:\d{2}$/.test(time))) return null;
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8));
  const hour = Number(time.slice(0, 2));
  const minute = Number(time.slice(3));
  const instant = new Date(year, month - 1, day, hour, minute);
  if (year < 100) instant.setFullYear(year, month - 1, day);
  if (localDateValue(instant) !== date || (time && (instant.getHours() !== hour || instant.getMinutes() !== minute)))
    return null;
  return instant.toISOString();
}

function TimePanel(props: ConditionProps & { field: TimeCondition["field"] }) {
  const { field, condition } = props;
  const initial = condition && (condition.field === "updated" || condition.field === "created") ? condition : undefined;
  const [op, setOp] = useState<TimeCondition["op"]>(initial?.op ?? "inLast");
  const [days, setDays] = useState(String(initial && "days" in initial ? initial.days : 7));
  const at = initial && "at" in initial ? initial.at : undefined;
  const instant = at ? new Date(at) : undefined;
  const initialDate = instant ? localDateValue(instant) : "";
  const initialTime =
    instant && (instant.getHours() || instant.getMinutes() || instant.getSeconds() || instant.getMilliseconds())
      ? `${pad(instant.getHours())}:${pad(instant.getMinutes())}`
      : "";
  const [date, setDate] = useState(initialDate);
  const [time, setTime] = useState(initialTime);
  const number = Number(days);
  let node: TimeCondition | null = null;
  let dateError: string | undefined;
  if (op === "inLast" || op === "notInLast") {
    if (Number.isInteger(number) && number >= 1 && number <= LIMITS.itemQueryDays) node = { field, op, days: number };
  } else {
    // Keep an existing instant's precision and its offset during a repeated local hour.
    const value = at && date === initialDate && time === initialTime ? at : localInstant(date, time);
    if (value) node = { field, op, at: value };
    else if (!date && time) dateError = "Pick a date.";
    else if (date && !time) dateError = "This date does not exist in your time zone.";
  }
  return (
    <ConditionFrame {...props} node={node}>
      <RadioGroup
        label="Operator"
        options={timeOperators}
        variant="plain"
        value={op}
        onChange={(value) => {
          const option = timeOperators.find((option) => option.value === value);
          if (option) setOp(option.value);
        }}
      />
      {op === "inLast" || op === "notInLast" ? (
        <TextField
          label="Days"
          className="mt-3"
          data-autofocus
          type="number"
          error={node ? undefined : `Enter a whole number from 1 to ${LIMITS.itemQueryDays}.`}
          required
          min={1}
          max={LIMITS.itemQueryDays}
          step={1}
          value={days}
          onChange={(event) => setDays(event.target.value)}
        />
      ) : (
        <>
          <TextField
            label="Date"
            className="mt-3"
            data-autofocus
            type="date"
            required
            hint={!date && !time ? "Pick a date to continue." : undefined}
            error={dateError}
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
          <TextField
            label="Time (optional)"
            className="mt-3"
            type="time"
            error={date && time && !node ? "This time does not exist on that date." : undefined}
            value={time}
            onChange={(event) => setTime(event.target.value)}
          />
        </>
      )}
    </ConditionFrame>
  );
}

export function ConditionPanel(props: ConditionProps) {
  const { field } = props;
  if (isTimeField(field)) return <TimePanel {...props} field={field} />;
  if (isYesNoField(field)) return <YesNoPanel {...props} field={field} />;
  return <ValueOrTextPanel {...props} field={field} />;
}

function ValueOrTextPanel(props: ConditionProps & { field: ValueField | "text" }) {
  const { field, choices, condition, apply } = props;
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
  const searchable = field === "branch" || field === "project";
  const trimmed = input.trim();
  const localSearch = trimmed.toLocaleLowerCase();
  const serverSearch = searchable ? trimmed.toLowerCase() : undefined;
  const schema = field === "project" ? ItemProjectRequest : ItemBranchRequest;
  const term = searchable && schema.safeParse({ q: input }).success ? input : "";
  const nameSearch = useQuery({
    ...(field === "project" ? itemProjectsQuery(term) : itemBranchesQuery(term)),
    enabled: term.length > 0,
    placeholderData: keepPreviousData,
  });
  let available = choices;
  if (searchable && term && nameSearch.data) {
    const ids = new Set(nameSearch.data);
    for (const { id } of choices[field]) ids.add(id);
    available = { ...choices, [field]: Array.from(ids, (id) => ({ id, name: id })) };
  }
  const plural = field === "project" ? "projects" : "branches";
  return (
    <ConditionFrame {...props} node={valid ? node : null}>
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
            {pickerChoices(field, values, available)
              .filter(({ name, key }) => {
                const text = key ? `${name} ${key}` : name;
                return (
                  text.toLocaleLowerCase().includes(localSearch) ||
                  (serverSearch !== undefined && text.toLowerCase().includes(serverSearch))
                );
              })
              .map(({ id, name, key }) =>
                condition ? (
                  <Checkbox
                    key={id}
                    label={<ChoiceName name={name} choiceKey={key} />}
                    aria-label={choiceText(name, key)}
                    checked={values.includes(id)}
                    className="items-center py-2 [@media(pointer:coarse)]:min-h-11"
                    onChange={() => setValues(toggleValue(values, id))}
                  />
                ) : (
                  <Button
                    key={id}
                    variant="ghost"
                    aria-label={choiceText(name, key)}
                    className="h-auto min-h-8 shrink-0 justify-start py-1 text-left [@media(pointer:coarse)]:min-h-11"
                    onClick={() => apply(valueCondition(field, op, [id]))}
                  >
                    <ChoiceName name={name} choiceKey={key} />
                  </Button>
                ),
              )}
          </div>
          {term && nameSearch.isFetching && (
            <p role="status" className="mt-2 text-13 text-fg-3">
              Loading {plural}…
            </p>
          )}
          {term && nameSearch.isError && (
            <div className="mt-2 flex items-center gap-2">
              <p role="alert" className="text-13 text-danger-fg">
                Could not search all {plural}.
              </p>
              <Button size="sm" className="[@media(pointer:coarse)]:min-h-10" onClick={() => void nameSearch.refetch()}>
                Retry
              </Button>
            </div>
          )}
        </>
      )}
    </ConditionFrame>
  );
}
