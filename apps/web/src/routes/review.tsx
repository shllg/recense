import { itemKind, RepoUrl, type ReviewView, reviewDownloadPath } from "@recense/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import {
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApiError, change } from "../api/client.ts";
import { mutationMessage, useViewedErrors, useViewedMutation, useViewedRevision } from "../api/mutations.ts";
import { reviewQuery, settingsQuery } from "../api/queries.ts";
import { DiffWorkersHold } from "../components/diff/worker-hold.ts";
import { AppFrame } from "../components/layout/AppFrame.tsx";
import { useReviewFrameActions } from "../components/layout/more-menu.ts";
import { PaneFrame, Panes } from "../components/layout/Panes.tsx";
import { PhoneTabs } from "../components/layout/PhoneTabs.tsx";
import { ReviewInbox } from "../components/layout/ReviewInbox.tsx";
import { ReviewTabs } from "../components/layout/ReviewTabs.tsx";
import { ReaderRendered } from "../components/reading/reader-rendered.ts";
import { ReviewCodeSheet } from "../components/review/ReviewCodeSheet.tsx";
import { type ReviewDialog, ReviewDialogs } from "../components/review/ReviewDialogs.tsx";
import { ReviewDiffPane } from "../components/review/ReviewDiffPane.tsx";
import { ReviewPageHeader } from "../components/review/ReviewPageHeader.tsx";
import { ReviewReadingPane } from "../components/review/ReviewReadingPane.tsx";
import { ReviewSendBar } from "../components/review/ReviewSendBar.tsx";
import { threadCounts } from "../components/status/ThreadStateBadge.tsx";
import { Button } from "../components/ui/Button.tsx";
import type { MenuOrigin } from "../components/ui/menu-origin.ts";
import { useToast } from "../components/ui/Toast.tsx";
import { Tooltip } from "../components/ui/Tooltip.tsx";
import { CommentOfferProvider } from "../lib/comment-offer.tsx";
import { useDiffCounts } from "../lib/diff-counts.ts";
import type { NavigateDiff } from "../lib/diff-navigation.ts";
import { declaredHeading } from "../lib/doc-navigation.ts";
import { docsCount } from "../lib/doc-view.ts";
import { downloadDocChoices, downloadHasComments, downloadHasDiff } from "../lib/download.ts";
import { requestDraftList } from "../lib/draft-list-request.ts";
import { draftKey, hasDraft, type SavedDraft, saveDraft } from "../lib/drafts.ts";
import { usePublishedRevision } from "../lib/events.tsx";
import { getHandoffNotice, useHasHandoffNotice } from "../lib/handoff-notices.ts";
import { keepItemsOrigin } from "../lib/item-query-url.ts";
import { useInboxCollapsed, useLayout, usePaneMode } from "../lib/layout.ts";
import { followReadingLink } from "../lib/reading-links.ts";
import { ReviewIssues } from "../lib/review-issues.ts";
import { leaveReviewSpot } from "../lib/review-link.ts";
import { useDownloadTheme } from "../lib/theme.ts";
import { TopicProgress, useTopicFoldDefaults } from "../lib/topic-folds.ts";
import { useCodeFocus } from "../lib/use-code-focus.ts";
import { useReadingIntent } from "../lib/use-reading-intent.ts";
import { useReadingTarget } from "../lib/use-reading-target.ts";
import { resumeDraft, useResumedDraft } from "../lib/use-resumed-draft.ts";
import { useReviewAddress } from "../lib/use-review-address.ts";
import { useReviewTab } from "../lib/use-review-tab.ts";
import { useShortcutHints } from "../lib/use-shortcut.tsx";
import { useWakeTimer } from "../lib/wake-timer.ts";

function LoadedReview({
  routeId,
  review,
  published,
  titleRef,
}: {
  routeId: string;
  review: ReviewView;
  published: number;
  titleRef: Ref<HTMLHeadingElement>;
}) {
  const theme = useDownloadTheme();
  const address = useReviewAddress(routeId, review, published);
  const { search, seq, query, landing } = address;
  const { mutate: markViewed } = useViewedMutation(review.id);
  const topicFolds = useTopicFoldDefaults(review.id, query.data);
  const viewedErrors = useViewedErrors(review.id);
  const onViewed = (paths: string[], viewed: boolean) => markViewed({ revision: seq, paths, viewed });
  const { counts: diffCounts } = useDiffCounts();
  const navigate = useNavigate({ from: "/r/$reviewId" });
  const client = useQueryClient();
  // A timed snooze ends on the server without an event: ask again when this one passes.
  useWakeTimer([review.snoozedUntil], () => {
    void client.invalidateQueries({ queryKey: ["review", review.id] });
    void client.invalidateQueries({ queryKey: ["inbox"] });
  });
  const layout = useLayout();
  const paneMode = usePaneMode();
  const readingId = useId();
  const [diffWorkers, setDiffWorkers] = useState<ReactElement | null>(null);
  const holdDiffWorkers = useCallback((keeper: ReactElement) => {
    setDiffWorkers((current) => current ?? keeper);
  }, []);
  // A pane's render count wakes a pending jump whose target mounts in that pane's own commit.
  const [paneRendered, setPaneRendered] = useState(0);
  const onPaneRendered = useCallback(() => setPaneRendered((value) => value + 1), []);
  const navigateDiff = useRef<NavigateDiff | null>(null);
  const onDiffNavigator = useCallback((navigate: NavigateDiff | null) => {
    navigateDiff.current = navigate;
  }, []);
  const [currentTopic, setCurrentTopic] = useState<string>();
  const revision = useViewedRevision(review.id, query.data);
  const repoUrl = revision?.repoUrl;
  const refs = revision?.issueRefs;
  const issues = useMemo(() => {
    const parsed = RepoUrl.safeParse(repoUrl);
    return parsed.success && refs?.length ? { repoUrl: parsed.data, refs } : null;
  }, [repoUrl, refs]);
  const viewedTopics = revision?.viewedTopics;
  const marks = useMemo(() => viewedTopics && new Map(viewedTopics.map((mark) => [mark.slug, mark])), [viewedTopics]);
  const topicProgress = useMemo(
    () =>
      marks
        ? {
            marks,
            defaults: topicFolds,
            toggle: (slug: string, viewed: boolean) => markViewed({ revision: seq, paths: [], topics: [slug], viewed }),
          }
        : null,
    [marks, topicFolds, markViewed, seq],
  );
  const [headerActions, setHeaderActions] = useState<HTMLElement | null>(null);
  const actionsTrigger = useRef<HTMLButtonElement>(null);
  const [dialog, setDialog] = useState<ReviewDialog | null>(null);
  // The item's kind describes its newest revision. Older revisions carry their own shape.
  const downloadableDiff =
    !!revision &&
    downloadHasDiff(revision) &&
    (revision.seq !== review.newestRevision || itemKind(review.kind).capabilities.diff);
  const openDownload =
    revision && (downloadDocChoices(revision).length > 0 || downloadHasComments(revision) || downloadableDiff)
      ? (origin?: MenuOrigin) => setDialog({ panel: "download", origin })
      : undefined;
  const diffFiles = revision?.files.filter((file) => file.role === "diff") ?? [];
  const draft = useResumedDraft(revision);
  const tabs = useReviewTab(revision, draft.resumed, search, diffFiles, layout, paneMode);
  const { tab, hasDiff, hasDocs, hasWriteup, readingTab } = tabs;
  const [toolbarSlot, setToolbarSlot] = useState<HTMLElement | null>(null);
  const [depthSlot, setDepthSlot] = useState<HTMLElement | null>(null);
  const [noticeSlot, setNoticeSlot] = useState<HTMLElement | null>(null);
  const blocked = useHasHandoffNotice(review.id);
  const diffChrome = useMemo(() => ({ toolbarSlot }), [toolbarSlot]);
  const focus = useCodeFocus(review, revision, tabs, search, layout, paneMode, blocked);
  const { panelOpen, resolvedCode } = focus;
  const target = useReadingTarget(review, revision, address, tabs, paneMode);
  const { docsVisible, openDoc } = target;
  const setRevision = (rev: number) => {
    void navigate({ state: keepItemsOrigin, search: { ...leaveReviewSpot(search), tab, rev } });
  };
  const navigation = useReadingIntent({
    routeId,
    review,
    revision,
    layout,
    paneMode,
    diffFiles,
    paneRendered,
    address,
    tabs,
    target,
    navigateDiff,
    navigate,
  });
  const { navigateReading } = navigation;
  const onNote = useCallback(
    (id: string) =>
      navigateReading(
        {
          ...search,
          tab: paneMode === "tabs" || layout === "phone" ? "diff" : "writeup",
          thread: undefined,
        },
        `diff-note-${id}`,
      ),
    [navigateReading, search, paneMode, layout],
  );
  const followLink = (event: MouseEvent) =>
    followReadingLink(event, { review, revision, address, target, focus, navigateReading });
  const onHeading = (id: string) => {
    if (!openDoc || !declaredHeading(openDoc, id)) return;
    navigateReading(
      { ...search, rev: seq, tab: "docs", doc: openDoc.path, thread: undefined },
      `h-${encodeURIComponent(id)}`,
      true,
    );
  };
  const resume = (draftToResume: SavedDraft) =>
    resumeDraft(draftToResume, { revision, search, readingTab, setResumed: draft.setResumed, navigateReading });
  const showDrafts = () => {
    requestDraftList(review.id);
    navigateReading({ ...search, tab: "comments", thread: undefined });
  };
  const commentOnReview = () => {
    const target = { kind: "review" } as const;
    const key = draftKey(review.id, target);
    if (!hasDraft(key)) saveDraft(key, "");
    resume({ key, target });
  };
  const tabProps = {
    id: review.id,
    search: { ...search, tab },
    hasDocs,
    hasDiff,
    hasWriteup,
    threadCounts: revision ? threadCounts(revision.threads) : undefined,
    filesCount: diffFiles.length,
    viewedCount: diffFiles.filter((file) => file.viewed === "viewed").length,
  };
  const ready = Math.max(published, review.newestRevision);
  const downloadHref = reviewDownloadPath(review.id, seq, [], { theme });
  const downloadReturnFocus = useReviewFrameActions(
    blocked
      ? undefined
      : {
          onCommentReview: revision ? commentOnReview : undefined,
          downloadHref,
          onDownload: openDownload ? () => openDownload() : undefined,
        },
  );
  const reviewProps = { review, revision, layout } as const;
  const paneProps = { ...reviewProps, address, tabs, paneMode, readingId, draft, onViewed };
  const page = (
    <DiffWorkersHold value={holdDiffWorkers}>
      {diffWorkers}
      <ReviewDialogs
        {...reviewProps}
        seq={seq}
        diffCounts={diffCounts}
        dialog={dialog}
        setDialog={setDialog}
        actionsTrigger={actionsTrigger}
        downloadReturnFocus={downloadReturnFocus}
        downloadableDiff={downloadableDiff}
        blocked={blocked}
      />
      <div className="contents" onClickCapture={followLink} onAuxClickCapture={followLink}>
        <ReviewCodeSheet
          review={review}
          revision={revision}
          blocked={blocked}
          seq={seq}
          search={search}
          focus={focus}
          onViewed={onViewed}
        />
        <Panes
          noticeSlot={setNoticeSlot}
          blocked={blocked}
          tab={tab}
          hasDiff={hasDiff}
          pending={!revision}
          codePanel={panelOpen ? `Code: ${resolvedCode?.title}` : undefined}
          readingLayout={docsVisible && (openDoc?.kind === "html" || openDoc?.kind === "pdf") ? "original" : undefined}
          phoneTabs={<PhoneTabs {...tabProps} />}
          tabs={
            <ReviewTabs
              {...tabProps}
              docsCount={docsCount(revision)}
              idBase={readingId}
              toolbarSlot={setToolbarSlot}
              depthSlot={layout !== "phone" ? setDepthSlot : undefined}
            />
          }
          sendBar={
            <ReviewSendBar
              {...reviewProps}
              ready={ready}
              query={query}
              noticeSlot={noticeSlot}
              headerActions={headerActions}
              actionsTrigger={actionsTrigger}
              commentOnReview={commentOnReview}
              onShowDrafts={showDrafts}
              openDownload={openDownload}
              downloadHref={downloadHref}
              setDialog={setDialog}
              navigate={navigate}
              client={client}
            />
          }
          header={
            <ReviewPageHeader
              {...reviewProps}
              seq={seq}
              diffCounts={diffCounts}
              ready={ready}
              tab={tab}
              landing={landing}
              titleRef={titleRef}
              setDepthSlot={setDepthSlot}
              setHeaderActions={setHeaderActions}
              setRevision={setRevision}
              viewedErrors={viewedErrors}
            />
          }
          reading={
            <ReaderRendered value={onPaneRendered}>
              <ReviewReadingPane
                {...paneProps}
                diffCounts={diffCounts}
                onHeading={onHeading}
                depthSlot={depthSlot}
                target={target}
                navigation={navigation}
                setCurrentTopic={setCurrentTopic}
                code={focus.code}
                onNote={onNote}
                resume={resume}
              />
            </ReaderRendered>
          }
          diff={
            <ReviewDiffPane
              {...paneProps}
              focus={focus}
              ref={focus.codePane}
              diffChrome={diffChrome}
              onDiffRendered={onPaneRendered}
              onDiffNavigator={onDiffNavigator}
              currentTopic={currentTopic}
            />
          }
        />
      </div>
    </DiffWorkersHold>
  );
  return (
    <TopicProgress value={topicProgress}>
      <ReviewIssues value={issues}>{page}</ReviewIssues>
    </TopicProgress>
  );
}

function BackToInbox() {
  const phone = useLayout() === "phone";
  const hint = useShortcutHints();
  const back = hint("inbox.back");
  return (
    <Tooltip content={phone ? undefined : "Back to the inbox"} kbd={back.kbd}>
      <Link to="/" aria-keyshortcuts={back["aria-keyshortcuts"]}>
        Back to the inbox
      </Link>
    </Tooltip>
  );
}

/** A review in the bin keeps its address: say so, and offer Restore, the bin and the inbox. */
function BinNotice({ reviewId }: { reviewId: string }) {
  const client = useQueryClient();
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const restore = async () => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      await change(`/api/v1/reviews/${encodeURIComponent(reviewId)}/restore`, "POST");
      await Promise.all([
        client.invalidateQueries({ queryKey: ["review", reviewId] }),
        client.invalidateQueries({ queryKey: ["revision", reviewId] }),
        client.invalidateQueries({ queryKey: ["inbox"] }),
        client.invalidateQueries({ queryKey: ["bin"] }),
      ]);
    } catch (error) {
      toast.show({ tone: "danger", title: mutationMessage(error as Error) });
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  return (
    <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
      <div className="flex flex-col items-start gap-3 p-5">
        <p role="status">This review is in the bin.</p>
        <Button variant="primary" loading={pending} onClick={() => void restore()}>
          Restore
        </Button>
        <Link to="/settings">Open the bin</Link>
        <BackToInbox />
      </div>
    </main>
  );
}
export function ReviewPage() {
  const { reviewId } = useParams({ from: "/r/$reviewId" });
  const query = useQuery(reviewQuery(reviewId));
  // ShortcutProvider starts the settings read in parallel with the review.
  const linksReady = useQuery({ ...settingsQuery(), enabled: false }).isFetched;
  const published = usePublishedRevision(reviewId);
  const [collapsed, setCollapsed] = useInboxCollapsed();
  const previousReviewId = useRef(reviewId);
  const pendingFocus = useRef(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (previousReviewId.current !== reviewId) {
      previousReviewId.current = reviewId;
      pendingFocus.current = true;
    }
    if (query.isError && !query.data) pendingFocus.current = false;
    if (pendingFocus.current && query.data?.id === reviewId) {
      pendingFocus.current = false;
      if (!getHandoffNotice(reviewId)) titleRef.current?.focus();
    }
  }, [reviewId, query.data, query.isError]);
  let content: ReactNode;
  // A refetch that answers 404 keeps the old data, so this check comes first.
  if (query.error instanceof ApiError && query.error.status === 404 && query.error.code === "unknown_review")
    content = (
      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        <div className="p-5">
          <p role="status">This review was deleted or never existed.</p>
          <BackToInbox />
        </div>
      </main>
    );
  // Same reason: a refetch that answers 409 keeps the old data.
  else if (query.error instanceof ApiError && query.error.status === 409 && query.error.code === "review_in_bin")
    content = <BinNotice reviewId={reviewId} />;
  else if (query.data)
    content = (
      <CommentOfferProvider key={reviewId}>
        <LoadedReview routeId={reviewId} review={query.data} published={published} titleRef={titleRef} />
      </CommentOfferProvider>
    );
  else
    content = (
      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        <div className="p-5">
          {query.isError ? (
            <>
              <p role="alert">Could not load this review.</p>
              <Button onClick={() => void query.refetch()}>Retry</Button>
            </>
          ) : (
            <p role="status">Loading review…</p>
          )}
        </div>
      </main>
    );
  return (
    <AppFrame review={{ linksReady, id: reviewId }}>
      <PaneFrame inbox={<ReviewInbox collapsed={collapsed} onCollapsedChange={setCollapsed} />}>{content}</PaneFrame>
    </AppFrame>
  );
}
