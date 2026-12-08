import { type ItemQueryDefinition, type ItemView, LIMITS, ViewName } from "@recense/contract";
import { type ReactNode, useId, useRef, useState } from "react";
import { ApiError } from "../../api/client.ts";
import { useCreateView } from "../../api/mutations.ts";
import { plural } from "../../lib/count.ts";
import { conditions, type FilterChoices, filterLabel } from "../../lib/item-filters.ts";
import { describeLabel } from "../items/filter-label.tsx";
import { Button } from "../ui/Button.tsx";
import { Dialog, type DialogProps } from "../ui/Dialog.tsx";
import { TextField } from "../ui/TextField.tsx";

type ViewDialogProps = Pick<DialogProps, "origin" | "returnFocus"> & {
  initialName: string;
  onClose: () => void;
};

export function ViewNameDialog({
  title,
  initialName,
  action,
  onSubmit,
  onClose,
  origin,
  returnFocus,
  children,
  failure,
}: ViewDialogProps & {
  title: string;
  action: string;
  failure: string;
  children?: ReactNode;
  onSubmit: (name: string) => Promise<void>;
}) {
  const formId = useId();
  const [name, setName] = useState(initialName);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  async function submit() {
    if (busy.current) return;
    const parsed = ViewName.safeParse(name);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Enter a view name.");
      return;
    }
    busy.current = true;
    setPending(true);
    try {
      await onSubmit(parsed.data);
    } catch (error) {
      const nameConflict =
        error instanceof ApiError &&
        error.status === 409 &&
        error.code === "invalid_state" &&
        (error.message === "A view with this name exists." ||
          error.message === `You can save at most ${LIMITS.savedViews} views. Delete one first.`);
      setError(nameConflict ? error.message : failure);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <Dialog
      open
      title={title}
      description={null}
      origin={origin}
      returnFocus={returnFocus}
      preferReturnFocus
      onOpenChange={(open) => {
        if (!open && !busy.current) onClose();
      }}
      actions={
        <>
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={pending}>
            {action}
          </Button>
        </>
      }
    >
      {children}
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <TextField
          data-autofocus
          label="View name"
          dir="auto"
          disabled={pending}
          value={name}
          error={error || undefined}
          onChange={(event) => {
            setName(event.target.value);
            const parsed = ViewName.safeParse(event.target.value);
            setError(parsed.error?.issues[0]?.message ?? "");
          }}
        />
      </form>
    </Dialog>
  );
}

export function SaveViewDialog({
  definition,
  choices,
  onSaved,
  title = "Save as view",
  ...props
}: ViewDialogProps & {
  title?: string;
  definition: ItemQueryDefinition;
  choices: FilterChoices;
  onSaved: (view: ItemView) => void;
}) {
  const create = useCreateView();
  const filters = conditions(definition);
  return (
    <ViewNameDialog
      {...props}
      title={title}
      action="Save view"
      failure="Could not save view."
      onSubmit={async (name) => onSaved(await create.mutateAsync({ name, definition }))}
    >
      {filters.length ? (
        <ul aria-label="Filters" className="flex flex-wrap gap-2">
          {filters.map((node, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: The stored definition can contain identical filters.
            <li key={index} className="max-w-full wrap-anywhere rounded-md border border-line-2 px-2 py-1 text-13">
              {describeLabel(filterLabel(node, choices)).content}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-14">All items</p>
      )}
      <p className="mt-2 mb-4 text-13 text-fg-3">
        {definition.sort === "created" ? "Recently created" : "Recently updated"} ·{" "}
        {definition.limit === null ? "No limit" : `At most ${definition.limit} ${plural(definition.limit, "item")}`}
      </p>
    </ViewNameDialog>
  );
}
