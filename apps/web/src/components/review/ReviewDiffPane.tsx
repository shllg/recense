import type { ReviewView, RevisionView } from "@recense/contract";
import { X } from "lucide-react";
import type { Ref } from "react";
import type { NavigateDiff } from "../../lib/diff-navigation.ts";
import type { useLayout, usePaneMode } from "../../lib/layout.ts";
import type { ReviewCodeFocus } from "../../lib/use-code-focus.ts";
import type { ResumedDraft } from "../../lib/use-resumed-draft.ts";
import type { ReviewAddress } from "../../lib/use-review-address.ts";
import type { ReviewTab } from "../../lib/use-review-tab.ts";
import { DiffChrome } from "../diff/diff-chrome.ts";
import { LazyDiffPane } from "../diff/LazyDiffPane.tsx";
import { isDiffTarget } from "../diff/targets.ts";
import { IconButton } from "../ui/IconButton.tsx";

interface ReviewDiffPaneProps {
  review: ReviewView;
  revision: RevisionView | undefined;
  layout: ReturnType<typeof useLayout>;
  readingId: string;
  paneMode: ReturnType<typeof usePaneMode>;
  address: ReviewAddress;
  tabs: ReviewTab;
  focus: ReviewCodeFocus;
  ref: Ref<HTMLDivElement>;
  draft: ResumedDraft;
  diffChrome: { toolbarSlot: HTMLElement | null };
  onDiffRendered: () => void;
  onDiffNavigator: (navigate: NavigateDiff | null) => void;
  currentTopic: string | undefined;
  onViewed: (paths: string[], viewed: boolean) => void;
}

export function ReviewDiffPane({
  review,
  revision,
  layout,
  readingId,
  paneMode,
  address,
  tabs,
  focus,
  ref,
  draft,
  diffChrome,
  onDiffRendered,
  onDiffNavigator,
  currentTopic,
  onViewed,
}: ReviewDiffPaneProps) {
  const { query, search, seq } = address;
  const { readingTab } = tabs;
  const { endResume, resumed } = draft;
  const { panelOpen, openCode, resolvedCode, codeLink, closeCode } = focus;
  return (
    <div
      ref={ref}
      {...(layout !== "phone" && paneMode === "tabs"
        ? {
            id: `${readingId}-diff-panel`,
            ...(!panelOpen ? { role: "tabpanel", "aria-labelledby": `${readingId}-tab-diff` } : {}),
          }
        : {})}
    >
      {revision ? (
        <DiffChrome value={diffChrome}>
          <LazyDiffPane
            key={seq}
            reviewId={review.id}
            revision={revision}
            focus={panelOpen ? openCode : undefined}
            focusBar={
              panelOpen && (
                <div className="em-diff-toolbar em-code-bar" data-diff-toolbar>
                  <bdi className="min-w-0 flex-1 truncate" title={resolvedCode?.title}>
                    {resolvedCode?.title}
                  </bdi>
                  <a className="shrink-0 text-12 text-fg-link" href={codeLink}>
                    Open in Diff tab
                  </a>
                  <IconButton label="Close code panel" icon={X} size="sm" tooltip={false} onClick={closeCode} />
                </div>
              )
            }
            resume={resumed?.target && isDiffTarget(resumed.target) ? resumed : undefined}
            onResumeEnd={endResume}
            onRendered={onDiffRendered}
            onNavigator={onDiffNavigator}
            currentTopic={currentTopic}
            writeupVisible={readingTab === "writeup" && paneMode === "split"}
            search={search}
            onViewed={onViewed}
          />
        </DiffChrome>
      ) : (
        <p role={query.isError ? "alert" : "status"} className="p-5">
          {query.isError ? "Could not load this revision." : "Loading revision…"}
        </p>
      )}
    </div>
  );
}
