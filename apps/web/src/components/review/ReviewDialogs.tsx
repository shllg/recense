import type { ReviewView, RevisionView } from "@recense/contract";
import type { RefObject } from "react";
import { useRevokeGrants } from "../../api/mutations.ts";
import type { useLayout } from "../../lib/layout.ts";
import type { DiffCounts } from "../diff/presentation.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import type { MenuOrigin } from "../ui/menu-origin.ts";
import { useToast } from "../ui/Toast.tsx";
import { DownloadDialog } from "./DownloadDialog.tsx";
import { ReviewFacts } from "./ReviewFacts.tsx";

export type ReviewDialog = { panel: "details" | "download" | "revoke"; origin?: MenuOrigin };

export function RevokeGrantsDialog({
  reviewId,
  origin,
  returnFocus,
  close,
}: {
  reviewId: string;
  origin?: MenuOrigin;
  returnFocus: RefObject<HTMLButtonElement | null>;
  close: () => void;
}) {
  const revoke = useRevokeGrants(reviewId);
  const toast = useToast();
  const confirm = async () => {
    try {
      await revoke.mutateAsync();
      close();
      toast.show({ tone: "success", title: "Second-opinion codes revoked" });
    } catch {
      toast.show({ tone: "danger", title: "Could not revoke second-opinion codes. Try again." });
    }
  };
  return (
    <Dialog
      open
      origin={origin}
      returnFocus={returnFocus}
      onOpenChange={(open) => !open && !revoke.isPending && close()}
      title="Revoke second-opinion codes?"
      description="All codes for this item will stop working. Existing comments will stay."
      actions={
        <>
          <Button data-autofocus disabled={revoke.isPending} onClick={close}>
            Cancel
          </Button>
          <Button variant="danger" loading={revoke.isPending} onClick={() => void confirm()}>
            Revoke codes
          </Button>
        </>
      }
    />
  );
}

interface ReviewDialogsProps {
  review: ReviewView;
  revision: RevisionView | undefined;
  layout: ReturnType<typeof useLayout>;
  seq: number;
  diffCounts: ReadonlyMap<string, DiffCounts>;
  dialog: ReviewDialog | null;
  setDialog: (dialog: ReviewDialog | null) => void;
  downloadableDiff: boolean;
  actionsTrigger: RefObject<HTMLButtonElement | null>;
  downloadReturnFocus: RefObject<HTMLButtonElement | null>;
  blocked: boolean;
}

export function ReviewDialogs({
  review,
  revision,
  layout,
  seq,
  diffCounts,
  dialog,
  setDialog,
  downloadableDiff,
  actionsTrigger,
  downloadReturnFocus,
  blocked,
}: ReviewDialogsProps) {
  const returnFocus = layout === "phone" ? downloadReturnFocus : actionsTrigger;
  return (
    <>
      {dialog?.panel === "revoke" && !blocked && !review.movedTo && (
        <RevokeGrantsDialog
          reviewId={review.id}
          origin={dialog.origin}
          returnFocus={returnFocus}
          close={() => setDialog(null)}
        />
      )}
      {!blocked && (
        <Dialog
          title="Review details"
          description={
            <span dir="auto" className="wrap-anywhere">
              {review.title}
            </span>
          }
          open={dialog?.panel === "details"}
          origin={dialog?.origin}
          onOpenChange={(open) => !open && setDialog(null)}
          returnFocus={returnFocus}
          preferReturnFocus
          actions={
            <Button data-autofocus onClick={() => setDialog(null)}>
              Close
            </Button>
          }
        >
          <ReviewFacts review={review} revision={revision} counts={diffCounts} details />
        </Dialog>
      )}
      {revision && !blocked && (
        <DownloadDialog
          key={`${review.id}:${seq}`}
          reviewId={review.id}
          revision={revision}
          hasDiff={downloadableDiff}
          open={dialog?.panel === "download"}
          origin={dialog?.origin}
          onOpenChange={(open) => !open && setDialog(null)}
          returnFocus={returnFocus}
        />
      )}
    </>
  );
}
