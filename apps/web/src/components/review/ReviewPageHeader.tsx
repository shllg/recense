import type { ReviewView, RevisionView } from "@recense/contract";
import type { Ref } from "react";
import { mutationMessage, type useViewedErrors } from "../../api/mutations.ts";
import type { useLayout } from "../../lib/layout.ts";
import type { ReviewAddress } from "../../lib/use-review-address.ts";
import type { ReviewTab } from "../../lib/use-review-tab.ts";
import type { DiffCounts } from "../diff/presentation.ts";
import { Banner } from "../ui/Banner.tsx";
import { Button } from "../ui/Button.tsx";
import { cn } from "../ui/utils.ts";
import { ReviewHeader } from "./ReviewHeader.tsx";

interface ReviewPageHeaderProps {
  review: ReviewView;
  revision: RevisionView | undefined;
  layout: ReturnType<typeof useLayout>;
  seq: number;
  diffCounts: ReadonlyMap<string, DiffCounts>;
  ready: number;
  titleRef: Ref<HTMLHeadingElement>;
  tab: ReviewTab["tab"];
  setDepthSlot: (element: HTMLElement | null) => void;
  setHeaderActions: (element: HTMLElement | null) => void;
  setRevision: (rev: number) => void;
  viewedErrors: ReturnType<typeof useViewedErrors>;
  landing: ReviewAddress["landing"];
}

export function ReviewPageHeader({
  review,
  revision,
  layout,
  seq,
  diffCounts,
  ready,
  titleRef,
  tab,
  setDepthSlot,
  setHeaderActions,
  setRevision,
  viewedErrors,
  landing,
}: ReviewPageHeaderProps) {
  return (
    <>
      {viewedErrors.errors.map((failure) => (
        <div key={failure.id} role="alert" className="px-4 py-2 text-danger-fg">
          <p>
            {failure.error && mutationMessage(failure.error)}{" "}
            <bdi>{failure.failedPaths?.[0] ?? failure.failedTopics?.[0]?.title}</bdi>
            {(failure.failedPaths?.length ?? 0) > 1 && ` and ${(failure.failedPaths?.length ?? 1) - 1} other files`}
          </p>
          <Button size="sm" variant="ghost" onClick={() => viewedErrors.dismiss(failure.id)}>
            Dismiss
          </Button>
        </div>
      ))}
      {(layout !== "phone" || tab !== "diff") && (
        <ReviewHeader
          review={review}
          revision={revision}
          counts={diffCounts}
          seq={seq}
          ready={ready}
          phone={layout === "phone"}
          titleRef={titleRef}
          depthSlot={layout === "phone" && tab === "writeup" ? setDepthSlot : undefined}
          onRevisionChange={setRevision}
          actionsSlot={setHeaderActions}
        />
      )}
      {(landing.note || landing.reserve) && (
        <div
          className={cn(
            "shrink-0 border-b border-line-1 bg-surface px-4",
            layout === "phone" ? "py-3" : "py-2",
            !landing.note && "invisible",
          )}
          aria-hidden={landing.note ? undefined : true}
        >
          <Banner tone="info" onDismiss={landing.dismiss}>
            {landing.note ?? landing.reserve}
          </Banner>
        </div>
      )}
    </>
  );
}
