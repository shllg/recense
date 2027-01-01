import { itemKind, NEEDS_YOU_PATH, RepoUrl, type ReviewView, reviewDownloadPath } from "@recense/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { X } from "lucide-react";
import {
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApiError, change } from "../api/client.ts";
import { mutationMessage, useViewedErrors, useViewedMutation, useViewedRevision } from "../api/mutations.ts";
import { reviewQuery, settingsQuery } from "../api/queries.ts";
import { AnswerControls, useReviewBusy } from "../api/use-answer-write.ts";
import { DiffWorkersHold } from "../components/diff/worker-hold.ts";
import { AppFrame } from "../components/layout/AppFrame.tsx";
import { useReviewFrameActions } from "../components/layout/more-menu.ts";
import { PaneFrame, Panes } from "../components/layout/Panes.tsx";
import { PhoneTabs } from "../components/layout/PhoneTabs.tsx";
import { ReviewInbox } from "../components/layout/ReviewInbox.tsx";
import { ReviewTabs } from "../components/layout/ReviewTabs.tsx";
import { ReaderRendered } from "../components/reading/reader-rendered.ts";
import { ReviewCodeSheet } from "../components/review/ReviewCodeSheet.tsx";
import { type ReviewDialog, ReviewDialogs, RevokeGrantsDialog } from "../components/review/ReviewDialogs.tsx";
import { ReviewDiffPane } from "../components/review/ReviewDiffPane.tsx";
import { ReviewPageHeader } from "../components/review/ReviewPageHeader.tsx";
import { ReviewReadingPane } from "../components/review/ReviewReadingPane.tsx";
import { ReviewSendBar } from "../components/review/ReviewSendBar.tsx";
import { ReviewArrival, SentNotice } from "../components/send/HandOver.tsx";
import { threadCounts } from "../components/status/ThreadStateBadge.tsx";
import { Button } from "../components/ui/Button.tsx";
import { IconButton } from "../components/ui/IconButton.tsx";
import { LazyPane } from "../components/ui/LazyPane.tsx";
import { Menu } from "../components/ui/Menu.tsx";
import type { MenuOrigin } from "../components/ui/menu-origin.ts";
import { useToast } from "../components/ui/Toast.tsx";
import { Tooltip } from "../components/ui/Tooltip.tsx";
import { CommentOfferProvider } from "../lib/comment-offer.tsx";
import { claimDraft } from "../lib/composer-owner.ts";
import { useDiffCounts } from "../lib/diff-counts.ts";
import type { NavigateDiff } from "../lib/diff-navigation.ts";
import { declaredHeading } from "../lib/doc-navigation.ts";
import { docsCount } from "../lib/doc-view.ts";
import { downloadDocChoices, downloadHasComments, downloadHasDiff } from "../lib/download.ts";
import { requestDraftList } from "../lib/draft-list-request.ts";
import { draftKey, hasDraft, reconcileDrafts, type SavedDraft, saveDraft } from "../lib/drafts.ts";
import { usePublishedRevision } from "../lib/events.tsx";
import { keepItemsOrigin } from "../lib/item-query-url.ts";
import { useInboxCollapsed, useLayout, usePaneMode } from "../lib/layout.ts";
import { loadQuestions } from "../lib/load-questions.ts";
import { answerTarget, unsentFeedback } from "../lib/questions.ts";
import { followReadingLink } from "../lib/reading-links.ts";
import { ReviewIssues } from "../lib/review-issues.ts";
import { leaveReviewSpot } from "../lib/review-link.ts";
import { useDownloadTheme } from "../lib/theme.ts";
import { TopicProgress, useTopicFoldDefaults } from "../lib/topic-folds.ts";
import { useCodeFocus } from "../lib/use-code-focus.ts";
import { ContributorFilter, useContributorFilter } from "../lib/use-contributor-filter.ts";
import { useItemsBackLink } from "../lib/use-items-back-link.ts";
import { QuestionPicks, useQuestionPicks } from "../lib/use-question-picks.ts";
import { useReadingIntent } from "../lib/use-reading-intent.ts";
import { useReadingTarget } from "../lib/use-reading-target.ts";
import { resumeDraft, useResumedDraft } from "../lib/use-resumed-draft.ts";
import { useReviewAddress } from "../lib/use-review-address.ts";
import { useReviewTab } from "../lib/use-review-tab.ts";
import { useRevokeGrantsItem, useSecondOpinionMenu } from "../lib/use-second-opinion-menu.ts";
import { useShortcutHints } from "../lib/use-shortcut.tsx";
import { useWakeTimer } from "../lib/wake-timer.ts";

function CloseQuestions({ ref }: { ref: Ref<HTMLAnchorElement> }) {
  const itemsLink = useItemsBackLink();
  return (
    <IconButton asChild size="lg" icon={X} label="Close questions">
      <Link ref={ref} {...(itemsLink || { to: "/" })} />
    </IconButton>
  );
}

function LoadedReview({
  routeId,
  setFullscreen,
  review,
  published,
  titleRef,
}: {
  routeId: string;
  setFullscreen: (on: boolean) => void;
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
  const linked =
    search.thread ??
    address.addressedThreadId ??
    (address.hash.startsWith("diff-thread-") ? address.hash.slice(12) : undefined);
  const { revision: visible, filter } = useContributorFilter(review.id, revision, linked);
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
  const from = address.location;
  const [selection, select] = useState<{ id: string; key?: string; seq: number; from: typeof from }>();
  const requested = selection?.seq === seq ? selection : undefined;
  const tabs = useReviewTab(revision, draft.resumed, search, diffFiles, layout, paneMode, !!requested);
  const { tab, hasDiff, hasDocs, hasWriteup, readingTab, ask, questionsTab, openQuestions } = tabs;
  const showQuestions = (ask || openQuestions !== undefined) && readingTab === questionsTab;
  const questionsVisible = showQuestions && (paneMode === "split" || tab !== "diff");
  // Keep the request through the jump, but Back must not revive a discarded note's tab.
  if (selection && selection.from !== from && (!requested || tab !== questionsTab)) select(undefined);
  const [toolbarSlot, setToolbarSlot] = useState<HTMLElement | null>(null);
  const [depthSlot, setDepthSlot] = useState<HTMLElement | null>(null);
  const diffChrome = useMemo(() => ({ toolbarSlot }), [toolbarSlot]);
  const focus = useCodeFocus(review, revision, tabs, search, layout, paneMode);
  const { panelOpen, resolvedCode } = focus;
  const target = useReadingTarget(review, revision, address, tabs, paneMode);
  const { docsVisible, openDoc } = target;
  const setRevision = (rev: number) => {
    void navigate({
      state: keepItemsOrigin,
      search: { ...leaveReviewSpot(search), tab: questionsVisible ? "questions" : tab, rev },
    });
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
  // Each press reaches mounted rows too. Keep it through the jump, never past another destination.
  const [rowFocus, setRowFocus] = useState<{ key: string; from: typeof from; hash: string; seq: number }>();
  const taken = useRef<typeof rowFocus>(undefined);
  if (
    rowFocus &&
    rowFocus.from !== from &&
    (tab !== "writeup" || rowFocus.hash !== address.hash || rowFocus.seq !== seq)
  )
    setRowFocus(undefined);
  const takeRowFocus = useCallback(
    (key: string) => {
      if (rowFocus?.key !== key || taken.current === rowFocus) return false;
      taken.current = rowFocus;
      return true;
    },
    [rowFocus],
  );
  const openQuestion = (id: string, key?: string, path?: string) => {
    draft.setResumed(null);
    // A saved file note can predate a row that now has the same id.
    const row =
      (!path || path === NEEDS_YOU_PATH) && revision?.writeup.needsYou?.find((item) => item.question?.id === id);
    if (row) {
      select(undefined);
      const block = row.blockIds[0];
      const hash = block ? `block-${block}` : "";
      setRowFocus(key ? undefined : { key: id, from, hash, seq });
      if (key) claimDraft(key, "needs-you");
      navigateReading({ ...search, tab: "writeup", thread: undefined }, hash);
      return;
    }
    setRowFocus(undefined);
    select({ id, key, seq, from });
    navigateReading({ ...search, tab: questionsTab, thread: undefined });
  };
  const resume = (note: SavedDraft) => {
    if (note.target?.kind === "question" && !note.threadId) {
      const { path, questionId } = note.target;
      if (path === NEEDS_YOU_PATH && !revision?.writeup.needsYou?.some((row) => row.question?.id === questionId)) {
        select(undefined);
        // A later Questions-only revision has no writeup pane. Keep its discarded row out of the deck.
        setRowFocus({ key: note.key, from, hash: "", seq });
        draft.setResumed({ ...note, tab: ask ? "comments" : "writeup" });
        if (!ask) navigateReading({ ...search, tab: "writeup", thread: undefined });
      } else openQuestion(questionId, note.key, path);
    } else resumeDraft(note, { revision, search, readingTab, setResumed: draft.setResumed, navigateReading });
  };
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
    idBase: readingId,
    search: { ...search, tab },
    ask,
    openQuestions,
    hasDocs,
    hasDiff,
    hasWriteup,
    threadCounts: visible ? threadCounts(visible.threads) : undefined,
    filesCount: diffFiles.length,
    viewedCount: diffFiles.filter((file) => file.viewed === "viewed").length,
  };
  const ready = Math.max(published, review.newestRevision);
  const downloadHref = reviewDownloadPath(review.id, seq, [], { theme });
  const picks = useQuestionPicks(revision, ready);
  const opinions = useSecondOpinionMenu(review, (origin) => setDialog({ panel: "revoke", origin }));
  const downloadReturnFocus = useReviewFrameActions({
    opinions,
    onCommentReview: revision ? commentOnReview : undefined,
    downloadHref,
    onDownload: openDownload ? () => openDownload() : undefined,
  });
  const reviewProps = { review, revision, layout } as const;
  const paneProps = { ...reviewProps, revision: visible, address, tabs, paneMode, readingId, draft, onViewed };
  const closeQuestions = useRef<HTMLAnchorElement>(null);
  const { resumed } = draft;
  const removedRowNote =
    resumed?.target?.kind === "question" && resumed.target.path === NEEDS_YOU_PATH
      ? { id: resumed.target.questionId, key: resumed.key }
      : undefined;
  const feedback =
    revision &&
    (revision.questionSet ||
      revision.writeup.needsYou?.some((row) => row.question) ||
      revision.threads.some(answerTarget))
      ? unsentFeedback(revision.threads)
      : undefined;
  // Recheck the active query when the review-wide save ends, even if the submitting card unmounted.
  const busy = useReviewBusy(review.id);
  const waiting = !!feedback && (busy || (query.isStale && query.isFetching));
  const currentThreads = !busy && !query.isStale && !query.isRefetchError ? revision?.threads : undefined;
  useLayoutEffect(() => {
    if (currentThreads) reconcileDrafts(review.id, currentThreads);
  }, [review.id, currentThreads]);
  const retry =
    feedback && !waiting && (query.isRefetchError || query.isStale || feedback.total !== review.unsentCount)
      ? () => {
          void client.invalidateQueries({ queryKey: ["revision", review.id, seq] });
          void client.invalidateQueries({ queryKey: ["review", review.id] });
        }
      : undefined;
  const fullScreen = ask && showQuestions && layout === "phone" && !hasDiff && !hasDocs;
  const close = fullScreen && <CloseQuestions ref={closeQuestions} />;
  const questions = showQuestions && revision && (
    <LazyPane
      key={seq}
      load={loadQuestions}
      loading="Loading questions…"
      error="Could not load questions."
      fallbackHeader={close && <div className="pt-[env(safe-area-inset-top)]">{close}</div>}
      paneProps={{
        review,
        revision: visible ?? revision,
        ready,
        phone: layout === "phone",
        close,
        selection: requested,
        onResumed: revision.questionSet ? () => select(undefined) : undefined,
        visible: questionsVisible,
        onRevisionChange: setRevision,
        onShowDrafts: showDrafts,
      }}
    />
  );
  useLayoutEffect(() => {
    setFullscreen(fullScreen);
    return () => setFullscreen(false);
  }, [setFullscreen, fullScreen]);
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
      />
      <div className="contents" onClickCapture={followLink} onAuxClickCapture={followLink}>
        <ReviewCodeSheet
          review={review}
          revision={visible}
          seq={seq}
          search={search}
          focus={focus}
          onViewed={onViewed}
        />
        {fullScreen ? (
          <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {questions}
            <SentNotice
              reviewId={review.id}
              agent={review}
              approved={review.state === "approved"}
              returnFocus={closeQuestions}
            />
          </main>
        ) : (
          <Panes
            tab={tab}
            hasDiff={hasDiff}
            pending={!revision}
            codePanel={panelOpen ? `Code: ${resolvedCode?.title}` : undefined}
            readingLayout={
              docsVisible && (openDoc?.kind === "html" || openDoc?.kind === "pdf") ? "original" : undefined
            }
            phoneTabs={<PhoneTabs {...tabProps} />}
            tabs={
              <ReviewTabs
                {...tabProps}
                docsCount={docsCount(revision)}
                toolbarSlot={setToolbarSlot}
                depthSlot={layout !== "phone" ? setDepthSlot : undefined}
              />
            }
            sendBar={
              <ReviewSendBar
                {...reviewProps}
                ready={ready}
                query={query}
                feedback={feedback}
                openQuestions={openQuestions}
                headerActions={headerActions}
                actionsTrigger={actionsTrigger}
                opinions={opinions}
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
                titleRef={showQuestions ? null : titleRef}
                setDepthSlot={setDepthSlot}
                setHeaderActions={setHeaderActions}
                setRevision={setRevision}
                viewedErrors={viewedErrors}
              />
            }
            reading={
              questions ? (
                <div
                  role="tabpanel"
                  id={`${readingId}-reading-panel`}
                  aria-labelledby={`${readingId}-tab-${questionsTab}`}
                  className="h-[calc(100%-var(--reading-tabs-height,0px))]"
                >
                  {questions}
                </div>
              ) : (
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
              )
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
        )}
      </div>
    </DiffWorkersHold>
  );
  return (
    <TopicProgress value={topicProgress}>
      <ReviewIssues value={issues}>
        <AnswerControls value={{ openQuestion, removedRowNote, takeRowFocus, waiting, retry, view: revision, ready }}>
          <QuestionPicks value={picks}>
            <ContributorFilter value={filter}>{page}</ContributorFilter>
          </QuestionPicks>
        </AnswerControls>
      </ReviewIssues>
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
  const phone = useLayout() === "phone";
  const restoreButton = useRef<HTMLButtonElement>(null);
  const [dialog, setDialog] = useState<{ origin?: MenuOrigin }>();
  const revoke = useRevokeGrantsItem(reviewId, (origin) => setDialog({ origin }), { load: true, pending });
  const more = useReviewFrameActions({ opinions: { revoke } });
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
        <div className="flex items-center gap-2">
          <Button ref={restoreButton} variant="primary" loading={pending} onClick={() => void restore()}>
            Restore
          </Button>
          {!phone && revoke && <Menu label="More review actions" items={[revoke]} />}
        </div>
        {dialog && (
          <RevokeGrantsDialog
            reviewId={reviewId}
            origin={dialog.origin}
            returnFocus={phone ? more : restoreButton}
            close={() => setDialog(undefined)}
          />
        )}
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
  const [questionsFullscreen, setFullscreen] = useState(false);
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
      titleRef.current?.focus();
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
    content = <BinNotice key={reviewId} reviewId={reviewId} />;
  else if (query.data)
    content = (
      <CommentOfferProvider>
        <LoadedReview
          setFullscreen={setFullscreen}
          routeId={reviewId}
          review={query.data}
          published={published}
          titleRef={titleRef}
        />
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
    <AppFrame review={{ linksReady, id: reviewId, questionsFullscreen }}>
      <PaneFrame inbox={<ReviewInbox collapsed={collapsed} onCollapsedChange={setCollapsed} />}>
        <ReviewArrival key={reviewId} reviewId={reviewId} dataUpdatedAt={query.dataUpdatedAt}>
          {content}
        </ReviewArrival>
      </PaneFrame>
    </AppFrame>
  );
}
