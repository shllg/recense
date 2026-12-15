import type { ReviewView, RevisionView } from "@recense/contract";
import type { RefObject } from "react";
import type { useLayout } from "../../lib/layout.ts";
import type { DiffCounts } from "../diff/presentation.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import type { MenuOrigin } from "../ui/menu-origin.ts";
import { DownloadDialog } from "./DownloadDialog.tsx";
import { ReviewFacts } from "./ReviewFacts.tsx";

export type ReviewDialog = { panel: "details" | "download"; origin?: MenuOrigin };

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
  return (
    <>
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
          returnFocus={layout === "phone" ? downloadReturnFocus : actionsTrigger}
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
          returnFocus={layout === "phone" ? downloadReturnFocus : actionsTrigger}
        />
      )}
    </>
  );
}
