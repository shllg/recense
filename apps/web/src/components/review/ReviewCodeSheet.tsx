import type { ReviewView, RevisionView } from "@recense/contract";
import type { ReviewCodeFocus } from "../../lib/use-code-focus.ts";
import type { ReviewSearch } from "../../router.tsx";
import { LazyDiffPane } from "../diff/LazyDiffPane.tsx";
import { Sheet } from "../ui/Sheet.tsx";

interface ReviewCodeSheetProps {
  review: ReviewView;
  revision: RevisionView | undefined;
  blocked: boolean;
  seq: number;
  search: ReviewSearch;
  focus: ReviewCodeFocus;
  onViewed: (paths: string[], viewed: boolean) => void;
}

export function ReviewCodeSheet({ review, revision, blocked, seq, search, focus, onViewed }: ReviewCodeSheetProps) {
  const { resolvedCode, codeMode, openCode, setCodeFocus, codeReturnFocus } = focus;
  return (
    revision &&
    !blocked && (
      <Sheet
        side="full"
        title={<bdi title={resolvedCode?.title}>{resolvedCode?.title}</bdi>}
        open={codeMode === "sheet" && !!openCode}
        onOpenChange={(open) => {
          if (!open) setCodeFocus(undefined);
        }}
        returnFocus={codeReturnFocus}
        bodyClassName="p-0 space-y-0"
        data-diff-scroll
      >
        <LazyDiffPane
          key={seq}
          reviewId={review.id}
          revision={revision}
          focus={openCode}
          search={search}
          onViewed={onViewed}
        />
      </Sheet>
    )
  );
}
