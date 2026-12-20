import type { ReviewView, RevisionView } from "@recense/contract";
import type { ComponentProps } from "react";
import { docKey, docView } from "../../lib/doc-view.ts";
import type { SavedDraft } from "../../lib/drafts.ts";
import type { useLayout, usePaneMode } from "../../lib/layout.ts";
import { readingPositionKey } from "../../lib/reading-position.ts";
import type { ReviewCodeFocus } from "../../lib/use-code-focus.ts";
import type { ReadingNavigation } from "../../lib/use-reading-intent.ts";
import { useFilesPosition } from "../../lib/use-reading-position.ts";
import type { ReadingTarget } from "../../lib/use-reading-target.ts";
import type { ResumedDraft } from "../../lib/use-resumed-draft.ts";
import type { ReviewAddress } from "../../lib/use-review-address.ts";
import type { ReviewTab } from "../../lib/use-review-tab.ts";
import type { DiffCounts } from "../diff/presentation.ts";
import { isDiffTarget } from "../diff/targets.ts";
import { FilesView } from "../files/FilesView.tsx";
import { ReadingFoldContext } from "../reading/ReadingGroup.tsx";
import { Composer } from "../threads/Composer.tsx";
import { Button } from "../ui/Button.tsx";
import { ReviewFacts } from "./ReviewFacts.tsx";
import { ReviewReading } from "./ReviewReading.tsx";

function Files({
  reviewId,
  visible,
  ...props
}: ComponentProps<typeof FilesView> & { reviewId: string; visible: boolean }) {
  useFilesPosition({ storageKey: readingPositionKey(reviewId, "files"), active: visible });
  return <FilesView {...props} />;
}

interface ReviewReadingPaneProps {
  review: ReviewView;
  revision: RevisionView | undefined;
  layout: ReturnType<typeof useLayout>;
  diffCounts: ReadonlyMap<string, DiffCounts>;
  readingId: string;
  paneMode: ReturnType<typeof usePaneMode>;
  depthSlot: HTMLElement | null;
  address: ReviewAddress;
  tabs: ReviewTab;
  target: ReadingTarget;
  navigation: ReadingNavigation;
  draft: ResumedDraft;
  setCurrentTopic: (slug: string | undefined) => void;
  onViewed: (paths: string[], viewed: boolean) => void;
  code: ReviewCodeFocus["code"];
  onNote: (id: string) => void;
  onHeading: (id: string) => void;
  resume: (draft: SavedDraft) => void;
}

export function ReviewReadingPane({
  review,
  revision,
  layout,
  diffCounts,
  readingId,
  paneMode,
  depthSlot,
  address,
  tabs,
  target,
  navigation,
  draft,
  setCurrentTopic,
  onViewed,
  code,
  onNote,
  onHeading,
  resume,
}: ReviewReadingPaneProps) {
  const { search, seq, hash, query, addressedThreadId, landing } = address;
  const { tab, readingTab, hasDiff } = tabs;
  const { docsVisible, openDoc, missingDoc, missingHeading, readingFolds, currentIntent, trail } = target;
  const { navigateReading, requested, intentState, threadJump, htmlNavigation } = navigation;
  const { resumed, resumedBlockId, endResume, resumedPlacement } = draft;
  return (
    <div className="contents">
      <div
        className={
          docsVisible && (openDoc?.kind === "html" || openDoc?.kind === "pdf") ? "em-original-panel" : undefined
        }
        {...(layout !== "phone"
          ? {
              role: "tabpanel" as const,
              id: `${readingId}-reading-panel`,
              "aria-labelledby": `${readingId}-tab-${readingTab}`,
            }
          : {})}
      >
        {query.isPending && (
          <p role="status" className="p-5">
            Loading revision…
          </p>
        )}
        {query.isError && (
          <div className="p-5">
            <p role="alert">Could not load this revision.</p>
            <Button onClick={() => void query.refetch()}>Retry</Button>
          </div>
        )}
        {(missingDoc || missingHeading) && (
          <p role="status" className="px-4 py-2">
            {missingDoc
              ? "Document not found. Showing all docs."
              : "Heading not found. Showing the top of the document."}
          </p>
        )}
        {revision && (
          <ReadingFoldContext value={readingFolds}>
            {readingTab === "files" ? (
              <Files
                key={`${seq}:files`}
                reviewId={review.id}
                visible={paneMode === "split" || tab !== "diff" || !hasDiff}
                revision={revision}
                counts={diffCounts}
                onViewed={onViewed}
                onNavigate={(file) =>
                  navigateReading(
                    {
                      ...search,
                      tab: paneMode === "tabs" ? "diff" : "files",
                      thread: undefined,
                    },
                    `diff-file-${file.id}`,
                  )
                }
              />
            ) : (
              <ReviewReading
                facts={layout !== "phone" && <ReviewFacts review={review} revision={revision} counts={diffCounts} />}
                depthSlot={depthSlot}
                key={`${seq}:${readingTab}`}
                reviewId={review.id}
                revision={revision}
                tab={readingTab}
                visible={paneMode === "split" || tab !== "diff" || !hasDiff}
                intentState={intentState}
                entry={trail.entry}
                returning={trail.returning}
                headingTarget={currentIntent.headingId}
                visit={requested?.token ?? currentIntent.navigation}
                preservePosition={!trail.returning && currentIntent.elementId.startsWith("diff-")}
                back={trail.back}
                onHeading={onHeading}
                search={search}
                openDoc={openDoc}
                targeted={!!hash || !!search.thread || (trail.returning && !!trail.entry.focus)}
                activeThreadId={currentIntent.threadId}
                addressedThreadId={addressedThreadId}
                threadJump={threadJump?.navigation === currentIntent.navigation ? threadJump : undefined}
                onOpenDoc={(doc) =>
                  navigateReading(
                    {
                      ...search,
                      rev: seq,
                      tab: "docs",
                      doc: doc.path,
                      view: docView(doc, search.view),
                      thread: undefined,
                    },
                    "",
                    docsVisible && !!openDoc && docKey(doc) === docKey(openDoc),
                  )
                }
                phone={layout === "phone"}
                onResume={resume}
                htmlNavigation={htmlNavigation?.threadId === currentIntent.threadId ? htmlNavigation : undefined}
                resolvedBlockId={landing.hash.startsWith("block-") ? landing.hash.slice(6) : ""}
                jump={landing.jump}
                composingPath={
                  resumed?.target?.kind === "html-span" || resumed?.target?.kind === "pdf-page"
                    ? resumed.target.path
                    : undefined
                }
                resumedBlockId={resumedBlockId}
                onCurrentTopic={layout !== "phone" && hasDiff ? setCurrentTopic : undefined}
                onNote={onNote}
                code={code}
              />
            )}
          </ReadingFoldContext>
        )}
        {resumed?.target && !isDiffTarget(resumed.target) && (
          <Composer
            surface="resumed"
            placeholder={false}
            reviewId={review.id}
            revision={seq}
            target={resumed.target}
            placement={resumed.threadId ? resumedPlacement : undefined}
            topics={revision?.topics}
            threadId={resumed.threadId}
            storageKey={resumed.key}
            onSaved={endResume}
            onCancel={endResume}
            wrap={(editor) => (
              <section aria-label="Resumed comment" className="sticky bottom-0 z-1 px-4 pt-4 pb-8 md:pr-8 md:pl-14">
                {editor}
              </section>
            )}
          />
        )}
      </div>
    </div>
  );
}
