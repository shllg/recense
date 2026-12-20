import type { ReviewView, RevisionView } from "@recense/contract";
import type { QueryClient } from "@tanstack/react-query";
import type { UseNavigateResult } from "@tanstack/react-router";
import { FileDown, Info, MessageSquarePlus } from "lucide-react";
import type { RefObject } from "react";
import { removeReviewQueries } from "../../api/mutations.ts";
import type { useLayout } from "../../lib/layout.ts";
import type { unsentFeedback } from "../../lib/questions.ts";
import type { ReviewAddress } from "../../lib/use-review-address.ts";
import type { SecondOpinionMenu } from "../../lib/use-second-opinion-menu.ts";
import { SendBar } from "../send/SendBar.tsx";
import type { MenuOrigin } from "../ui/menu-origin.ts";
import type { ReviewDialog } from "./ReviewDialogs.tsx";

interface ReviewSendBarProps {
  review: ReviewView;
  revision: RevisionView | undefined;
  layout: ReturnType<typeof useLayout>;
  ready: number;
  query: ReviewAddress["query"];
  feedback?: ReturnType<typeof unsentFeedback>;
  noticeSlot: HTMLElement | null;
  headerActions: HTMLElement | null;
  actionsTrigger: RefObject<HTMLButtonElement | null>;
  opinions?: SecondOpinionMenu;
  commentOnReview: () => void;
  onShowDrafts: () => void;
  openDownload: ((origin?: MenuOrigin) => void) | undefined;
  downloadHref: string;
  setDialog: (dialog: ReviewDialog | null) => void;
  navigate: UseNavigateResult<"/r/$reviewId">;
  client: QueryClient;
}

export function ReviewSendBar({
  review,
  revision,
  layout,
  ready,
  query,
  feedback,
  noticeSlot,
  headerActions,
  actionsTrigger,
  opinions,
  commentOnReview,
  onShowDrafts,
  openDownload,
  downloadHref,
  setDialog,
  navigate,
  client,
}: ReviewSendBarProps) {
  return (
    <SendBar
      key={review.id}
      onShowDrafts={onShowDrafts}
      noticeContainer={noticeSlot}
      headerActions={layout !== "phone" ? headerActions : undefined}
      actionsTrigger={layout !== "phone" ? actionsTrigger : undefined}
      onActionsOpenChange={layout !== "phone" ? opinions?.onOpenChange : undefined}
      revokeItem={layout !== "phone" ? opinions?.revoke : undefined}
      leadingItems={
        layout !== "phone"
          ? [
              {
                label: "Comment on review",
                icon: MessageSquarePlus,
                disabled: !revision,
                opensDialog: true,
                onSelect: commentOnReview,
              },
              openDownload
                ? { label: "Download…", icon: FileDown, opensDialog: true, onSelect: openDownload }
                : {
                    label: "Download…",
                    icon: FileDown,
                    asChild: true,
                    children: (
                      <a href={downloadHref} download>
                        Download…
                      </a>
                    ),
                  },
              {
                label: "Review details…",
                icon: Info,
                opensDialog: true,
                onSelect: (origin) => setDialog({ panel: "details", origin }),
              },
              ...(opinions ? [opinions.issue] : []),
            ]
          : undefined
      }
      reviewId={review.id}
      revision={revision?.seq}
      newestRevision={ready}
      revisionError={query.isError}
      unsentCount={feedback?.total ?? review.unsentCount}
      unsentAnswers={feedback?.answers}
      approved={review.state === "approved"}
      agent={{
        agentWaiting: review.agentWaiting,
        pendingSend: review.pendingSend,
        pickedUpAt: review.pickedUpAt,
        releasedAt: review.releasedAt,
        newestRevision: review.newestRevision,
      }}
      lifecycle={{
        title: review.title,
        groupId: review.groupId,
        tags: review.tags,
        pinned: review.pinnedAt !== null,
        state: review.state,
        snoozed: review.snoozed,
        snoozedUntil: review.snoozedUntil,
        onDeleted: () => {
          void navigate({ to: "/" }).then(() => {
            removeReviewQueries(client, review.id);
          });
        },
      }}
      phone={layout === "phone"}
    />
  );
}
