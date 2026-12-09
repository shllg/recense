import type { ItemView } from "@recense/contract";
import { useRef, useState } from "react";
import { isMissingView, useDeleteView, useUpdateView } from "../../api/mutations.ts";
import { useInboxViewStore } from "../../lib/inbox-view.tsx";
import { Button } from "../ui/Button.tsx";
import { Dialog, type DialogProps } from "../ui/Dialog.tsx";
import { ViewNameDialog } from "./SaveViewDialog.tsx";

type Props = Pick<DialogProps, "origin" | "returnFocus"> & { view: ItemView; onClose: () => void };

export function RenameViewDialog({ view, onClose, ...props }: Props) {
  const rename = useUpdateView(view.key, "rename");
  return (
    <ViewNameDialog
      {...props}
      title="Rename view"
      action="Rename view"
      initialName={view.name}
      failure="Could not rename view."
      onClose={onClose}
      onSubmit={async (name) => {
        try {
          await rename.mutateAsync({ name });
          onClose();
        } catch (error) {
          // The refreshed list dismisses the dialog and restores focus when its row is gone.
          if (!isMissingView(error)) throw error;
        }
      }}
    />
  );
}

export function DeleteViewDialog({ view, onClose, onDeleted, ...props }: Props & { onDeleted: () => void }) {
  const remove = useDeleteView();
  const store = useInboxViewStore();
  const deleting = useRef(false);
  const [error, setError] = useState("");
  async function deleteView() {
    if (deleting.current) return;
    deleting.current = true;
    try {
      const result = await remove.mutateAsync(view.key);
      store.syncStoredView();
      if (store.snapshot().viewKey === view.key) store.update({ viewKey: "all", filter: "" });
      if (result === "deleted") onDeleted();
    } catch {
      setError("Could not delete view.");
    } finally {
      deleting.current = false;
    }
  }
  return (
    <Dialog
      {...props}
      open
      preferReturnFocus
      title={`Delete "${view.name}"?`}
      titleClassName="wrap-anywhere"
      description="Your items and tags stay in the inbox."
      onOpenChange={(open) => {
        if (!open && !deleting.current) onClose();
      }}
      actions={
        <>
          <Button variant="ghost" data-autofocus disabled={remove.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" loading={remove.isPending} onClick={() => void deleteView()}>
            Delete view
          </Button>
        </>
      }
    >
      {error && <p role="alert">{error}</p>}
    </Dialog>
  );
}
