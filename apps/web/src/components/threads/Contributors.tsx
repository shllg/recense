import type { Contributor } from "@recense/contract";
import { type ContextType, type RefObject, useState } from "react";
import { mutationMessage, useReviewMutation } from "../../api/mutations.ts";
import { contributorRows, opinionLabel } from "../../lib/contributors.ts";
import { plural } from "../../lib/count.ts";
import { useReadOnlyReview } from "../../lib/read-only-review.ts";
import type { ContributorFilter } from "../../lib/use-contributor-filter.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { useToast } from "../ui/Toast.tsx";
import { ContributorByline } from "./ContributorByline.tsx";

export function Contributors({
  reviewId,
  filter,
  returnFocus,
}: {
  reviewId: string;
  filter: NonNullable<ContextType<typeof ContributorFilter>>;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const { rows, total, hiddenCount } = contributorRows(filter.threads, filter.hidden);
  const [deleting, setDeleting] = useState<Contributor>();
  const mutation = useReviewMutation(reviewId);
  const toast = useToast();
  const readOnly = useReadOnlyReview();
  const remove = async () => {
    if (!deleting || mutation.isPending) return;
    try {
      await mutation.mutateAsync({
        path: `/api/v1/reviews/${encodeURIComponent(reviewId)}/contributors/clear`,
        body: deleting,
      });
    } catch (error) {
      toast.show({ tone: "danger", title: mutationMessage(error as Error) });
    }
    setDeleting(undefined);
  };
  if (!rows.size && !deleting) return null;
  return (
    <>
      {rows.size > 0 && (
        <details className="em-contributors">
          <summary>
            {opinionLabel({ count: total, contributors: rows.size })}
            {hiddenCount > 0 && ` · ${hiddenCount} hidden`}
          </summary>
          <ul>
            {Array.from(rows, ([key, { contributor, count, hidden, canDelete }]) => (
              <li key={key} className="flex flex-wrap items-center gap-2 border-t border-line-1 py-2">
                <div className="min-w-0 flex-1 basis-44 text-13">
                  <ContributorByline contributor={contributor} />
                  <div className="text-fg-3 [font:var(--type-meta)]">
                    {count} {plural(count, "comment")}
                  </div>
                </div>
                <Button size="sm" onClick={() => filter.toggle(contributor)}>
                  {hidden ? "Show" : "Hide"}
                </Button>
                {!readOnly && canDelete && (
                  <Button size="sm" variant="danger" onClick={() => setDeleting(contributor)}>
                    Delete all…
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {deleting && (
        <Dialog
          open
          title="Delete all comments from this contributor?"
          description={
            <>
              <ContributorByline contributor={deleting} />. This deletes all their comments on this item, including
              dismissed ones. Your own replies stay. Picks you followed stay. This cannot be undone.
            </>
          }
          returnFocus={returnFocus}
          onOpenChange={(open) => {
            if (!open && !mutation.isPending) setDeleting(undefined);
          }}
          actions={
            <>
              <Button
                data-autofocus
                className="any-pointer-coarse:min-h-(--touch-min)"
                disabled={mutation.isPending}
                onClick={() => setDeleting(undefined)}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                className="any-pointer-coarse:min-h-(--touch-min)"
                loading={mutation.isPending}
                onClick={remove}
              >
                Delete all
              </Button>
            </>
          }
        />
      )}
    </>
  );
}
