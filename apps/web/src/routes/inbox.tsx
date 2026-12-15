import { type InboxItem, isRunnableDefinition, LIMITS } from "@recense/contract";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, PanelLeftClose } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { doneQuery, inboxQuery, serverNow } from "../api/queries.ts";
import { GroupActions } from "../components/inbox/GroupActions.tsx";
import { InboxViewField } from "../components/inbox/InboxViewField.tsx";
import { PinOrderList, PinOrderProvider } from "../components/inbox/PinOrder.tsx";
import { needsAttention, ReviewRow } from "../components/inbox/ReviewRow.tsx";
import { RowMenuProvider } from "../components/inbox/RowMenu.tsx";
import { AppFrame } from "../components/layout/AppFrame.tsx";
import { Button } from "../components/ui/Button.tsx";
import { Icon } from "../components/ui/Icon.tsx";
import { IconButton } from "../components/ui/IconButton.tsx";
import { cn } from "../components/ui/utils.ts";
import { plural } from "../lib/count.ts";
import { useInboxArrivals } from "../lib/inbox-arrivals.tsx";
import {
  adjacentInboxItem,
  adjacentInboxRow,
  inboxSections,
  inboxSequence,
  jumpRows,
  sectionOpen,
} from "../lib/inbox-list.ts";
import { type InboxSurface, useInboxScroll, useInboxView, useSavedInboxItems } from "../lib/inbox-view.tsx";
import { editViewLink } from "../lib/item-query-url.ts";
import { useLayout } from "../lib/layout.ts";
import { jumpCommands } from "../lib/shortcuts.ts";
import { useJumpShortcuts, useShortcut, useShortcutKeys } from "../lib/use-shortcut.tsx";
import { useWakeTimer } from "../lib/wake-timer.ts";

function attentionSummary(items: InboxItem[]) {
  const attention = items.filter(needsAttention).length;
  const origins = [...new Set(items.map((item) => item.origin.id))];
  const needsYou = attention ? `${attention} ${plural(attention, "needs", "need")} you` : "Nothing needs you";
  return `${needsYou} · ${origins.length} ${plural(origins.length, "machine")}`;
}

export function Inbox({
  surface,
  compact = false,
  hideHead = false,
  onCollapse,
  onOpen,
  searchRef,
}: {
  surface: InboxSurface;
  compact?: boolean;
  hideHead?: boolean;
  onCollapse?: () => void;
  onOpen?: () => void;
  searchRef?: React.Ref<HTMLInputElement>;
}) {
  const state = useInboxView();
  const { search, open, view, matches, updateView } = state;
  const filter = search.data;
  const saved = useSavedInboxItems(view, filter);
  const builtIn = view?.builtIn;
  const query = useQuery({ ...inboxQuery(), enabled: !!builtIn });
  const emptyInbox = query.isSuccess && query.data.items.length === 0 && query.data.groups.length === 0;
  const done = useInfiniteQuery({ ...doneQuery({}), enabled: !!builtIn && emptyInbox });
  const donePage = done.data?.pages[0];
  const layout = useLayout();
  const jumpKeys = surface !== "sheet" && layout !== "phone";
  const keys = useShortcutKeys();
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const { reviewId } = useParams({ strict: false });
  const [viewMenu, setViewMenu] = useState<"all" | "others" | null>(null);
  const clearSearch = () => {
    updateView({ filter: "" });
    input.current?.focus();
  };
  // The pane scrolls its list; the page and sheet scroll the inbox's parent.
  const scroller = () => (surface === "pane" ? list.current : root.current?.parentElement);
  useInboxScroll(surface, scroller, builtIn ? !!query.data : !!view && !!saved.query.data);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(interval);
  }, []);
  const items = query.data?.items ?? [];
  const wall = Date.now();
  const estimate = query.data ? serverNow(query.data, wall) : wall;
  const approvalWake = (review: InboxItem) =>
    review.activeUntil === null ? null : new Date(wall + (Date.parse(review.activeUntil) - estimate)).toISOString();
  const client = useQueryClient();
  // Snoozes and approval windows end without an event: ask again when either time passes.
  // Until the refetch lands, a passed snooze reads "waking up".
  useWakeTimer(
    items.flatMap((review) => [review.snoozedUntil, approvalWake(review)]),
    (passed) => {
      setNow(Date.now());
      void client.invalidateQueries({ queryKey: ["inbox"] });
      for (const review of items) {
        const activeUntil = approvalWake(review);
        if (
          (review.snoozedUntil && passed.includes(review.snoozedUntil)) ||
          (activeUntil && passed.includes(activeUntil))
        )
          void client.invalidateQueries({ queryKey: ["review", review.id] });
      }
    },
  );
  const sections = builtIn
    ? inboxSections(items, estimate, {
        matches,
        filter,
        open,
        groups: query.data?.groups,
      })
    : [];
  const ordered = builtIn ? sections : [{ key: "saved", expanded: true, rows: saved.rows }];
  const numberedRows = jumpKeys ? jumpRows(ordered, jumpCommands.length) : [];
  useJumpShortcuts(
    (index) => {
      const item = numberedRows[index]?.row;
      if (!item) return;
      void navigate({ to: "/r/$reviewId", params: { reviewId: item.id }, search: { rev: item.newestRevision } });
      onOpen?.();
    },
    { enabled: jumpKeys, priority: 10 },
  );
  const filteredCount = sections.reduce((count, section) => count + section.rows.length, 0);
  const move = (delta: 1 | -1) => {
    if (reviewId && surface !== "sheet") {
      const item = adjacentInboxItem(inboxSequence(ordered), reviewId, delta);
      if (!item) return false;
      void navigate({ to: "/r/$reviewId", params: { reviewId: item.id }, search: { rev: item.newestRevision } });
      onOpen?.();
    } else {
      const links = [...(root.current?.querySelectorAll<HTMLAnchorElement>("a[data-inbox-row]") ?? [])];
      const focusedRow = document.activeElement?.closest("li")?.querySelector<HTMLAnchorElement>("a[data-inbox-row]");
      const focusedIndex = focusedRow ? links.indexOf(focusedRow) : -1;
      const index = adjacentInboxRow(
        links.map((link) => link.dataset.inboxRow ?? ""),
        focusedIndex >= 0 ? focusedIndex : links.findIndex((link) => link.getAttribute("aria-current") === "page"),
        delta,
      );
      const link = links[index];
      if (!link) return false;
      link.focus();
      link.scrollIntoView({ block: "nearest" });
    }
    return true;
  };
  useShortcut("inbox.next", () => move(1), { priority: 10 });
  useShortcut("inbox.previous", () => move(-1), { priority: 10 });
  useShortcut(
    "inbox.filter",
    () => {
      setViewMenu("all");
      return true;
    },
    { enabled: state.views?.length !== 0, priority: 10 },
  );
  useShortcut(
    "inbox.search",
    () => {
      if (!input.current) return false;
      input.current.focus();
      return true;
    },
    { priority: 10 },
  );
  const highlighted = useInboxArrivals(items);
  const Heading = compact ? "h3" : "h2";
  const viewItems = builtIn ? (matches ? items.filter((item) => matches(item, estimate)) : items) : saved.rows;
  const { partialTotal } = saved;
  const results = builtIn ? query : saved.query;
  const viewProblem = !view
    ? "This view is unavailable."
    : !isRunnableDefinition(view.definition)
      ? "This view needs a newer recense."
      : saved.missingTag
        ? "A tag used by this view was deleted."
        : null;
  const loadingViews = !view && !state.views && !state.viewsQuery.isError;
  const failedViews = !view && !state.views && state.viewsQuery.isError;
  const emptyView =
    view &&
    results.isSuccess &&
    (builtIn ? filteredCount === 0 : saved.rows.length === 0) &&
    (filter || view.key !== "all");
  const renderRow = (review: InboxItem, key: string, showPin: boolean) => {
    const command = jumpCommands[numberedRows.findIndex((entry) => entry.key === key && entry.row.id === review.id)];
    return (
      <ReviewRow
        key={review.id}
        review={review}
        now={now}
        pinned={showPin && review.pinnedAt !== null}
        onOpen={onOpen}
        highlight={highlighted.has(review.id)}
        jumpBinding={command ? keys[command] : null}
        tagLimit={compact || layout === "phone" ? 1 : 3}
      />
    );
  };
  return (
    <div
      ref={root}
      data-row-menu-surface
      className={compact ? "flex min-h-0 flex-1 flex-col" : "mx-auto w-full max-w-[760px] px-5 pt-8 pb-20"}
    >
      {!hideHead &&
        (compact ? (
          <div className="flex items-center justify-between pt-2.5 pr-2 pb-1.5 pl-4">
            <h2 className="text-13 font-medium leading-[1.2] text-fg-2">Inbox</h2>
            <IconButton label="Collapse inbox" icon={PanelLeftClose} size="sm" onClick={onCollapse} />
          </div>
        ) : (
          <div className="mb-4 flex flex-wrap items-baseline gap-x-3">
            <h1 className="text-24 font-semibold leading-(--lh-tight) tracking-(--tracking-tight)">Inbox</h1>
            {!viewProblem && results.data && (
              <p className="mt-1 text-14 text-fg-3">
                {partialTotal === undefined
                  ? attentionSummary(viewItems)
                  : `${partialTotal} ${plural(partialTotal, "item")}`}
              </p>
            )}
          </div>
        ))}
      <div className={compact ? "px-2.5 pb-2" : "mb-3"}>
        <InboxViewField
          state={
            viewMenu === "others" ? { ...state, views: state.views?.filter(({ key }) => key !== state.viewKey) } : state
          }
          open={viewMenu !== null}
          onOpenChange={(open) => setViewMenu(open ? "all" : null)}
          onOpenItems={onOpen}
          clearSearch={clearSearch}
          inputRef={(node) => {
            input.current = node;
            if (typeof searchRef === "function") return searchRef(node);
            if (searchRef) searchRef.current = node;
          }}
        />
      </div>
      <div ref={list} className={compact ? "relative min-h-0 flex-1 overflow-y-auto px-1.5 pt-1 pb-3" : "py-1"}>
        {(loadingViews || (!viewProblem && results.isPending)) && (
          <p role="status" className="p-4">
            {loadingViews ? "Loading views…" : builtIn ? "Loading reviews…" : "Loading items…"}
          </p>
        )}
        {(failedViews || (!viewProblem && results.isError)) && (
          <div className="p-4">
            <p role="alert">
              {failedViews ? "Could not load views." : builtIn ? "Could not load reviews." : "Could not load items."}
            </p>
            <Button onClick={() => void (failedViews ? state.viewsQuery.refetch() : results.refetch())}>Retry</Button>
          </div>
        )}
        {emptyInbox && view?.key === "all" && !filter && (
          <p className="p-4 text-fg-3">
            {donePage?.items.length ? (
              <>
                Nothing in the inbox. Done items older than the Done window are in{" "}
                <Link to="/settings" hash="done" onClick={onOpen}>
                  Settings → Done
                </Link>
                .
              </>
            ) : donePage ? (
              "No reviews yet."
            ) : (
              "Nothing in the inbox."
            )}
          </p>
        )}
        {!loadingViews && !failedViews && (viewProblem || emptyView) && (
          <div className="p-4">
            <p className="text-fg-3">
              {viewProblem ?? (filter ? "No items match your search." : `No items in ${view?.name}.`)}
            </p>
            {saved.missingTag && view ? (
              <Button asChild variant="ghost" className="-ml-3 any-pointer-coarse:min-h-(--touch-min)">
                <Link {...editViewLink(view.key)} onClick={onOpen}>
                  Edit view…
                </Link>
              </Button>
            ) : (
              <Button
                variant="ghost"
                className="-ml-3 any-pointer-coarse:min-h-(--touch-min)"
                onClick={!viewProblem && filter ? clearSearch : () => setViewMenu("others")}
              >
                {!viewProblem && filter ? "Clear search" : "Choose another view"}
              </Button>
            )}
          </div>
        )}
        <PinOrderProvider
          rows={sections.find((section) => section.list === "pinned" && section.expanded)?.rows ?? []}
          source={query.data}
        >
          <RowMenuProvider items={builtIn ? items : saved.rows}>
            {saved.rows.length > 0 && <ul>{saved.rows.map((row) => renderRow(row, "saved", true))}</ul>}
            {saved.hasMore && (
              <Button className="mt-4" loading={saved.query.isFetching} onClick={saved.loadMore}>
                Load more
              </Button>
            )}
            {query.data &&
              sections.map(({ key, list, title, count, rows, nothingActive, expanded, group, empty, unloaded }) => {
                if (
                  rows.length === 0 &&
                  !empty &&
                  !unloaded &&
                  !(nothingActive && items.length > 0 && filteredCount > 0)
                )
                  return null;
                const heading = (
                  <>
                    <span
                      dir={group ? "auto" : undefined}
                      className={group ? "min-w-0 truncate" : undefined}
                      title={group ? title : undefined}
                    >
                      {title}
                    </span>
                    {list !== "done" && (
                      <span className={cn("ml-1.5 font-normal tabular-nums text-fg-2", group && "shrink-0")}>
                        {count}
                      </span>
                    )}
                  </>
                );
                const headingClass =
                  "m-0 flex items-center gap-2 px-2.5 pt-3 pb-1 text-13 font-semibold leading-(--lh-snug) tracking-(--tracking-label) text-fg-2 uppercase";
                const rowList = rows.map((review) => renderRow(review, key, list !== "pinned"));
                return (
                  <section key={key} aria-label={title}>
                    <Heading className={headingClass}>
                      {!filter ? (
                        <button
                          type="button"
                          aria-expanded={expanded}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 font-[inherit] text-[inherit] uppercase",
                            group && "min-w-0",
                          )}
                          onClick={() =>
                            updateView((view) => ({ open: { ...view.open, [key]: !sectionOpen(view.open, key) } }))
                          }
                        >
                          <Icon icon={expanded ? ChevronDown : ChevronRight} size={12} />
                          {heading}
                        </button>
                      ) : (
                        <span className={group ? "inline-flex min-w-0 items-center" : undefined}>{heading}</span>
                      )}
                      <span aria-hidden="true" className={cn("h-px flex-1 bg-line-2", group && "min-w-4 shrink-0")} />
                      {group && <GroupActions group={group} compact={compact} afterDeleteFocus={input} />}
                    </Heading>
                    {expanded && empty && <p className="px-2.5 py-2 text-13 text-fg-3">No items in this group yet.</p>}
                    {expanded && unloaded && (
                      <p className="px-2.5 py-2 text-13 text-fg-3">
                        Its items are past the {LIMITS.inboxItems} grouped items the inbox shows.
                      </p>
                    )}
                    {expanded && nothingActive && <p className="px-2.5 py-2 text-13 text-fg-3">No active reviews.</p>}
                    {expanded &&
                      rows.length > 0 &&
                      (list === "pinned" ? <PinOrderList>{rowList}</PinOrderList> : <ul>{rowList}</ul>)}
                  </section>
                );
              })}
          </RowMenuProvider>
        </PinOrderProvider>
      </div>
    </div>
  );
}
export function InboxPage() {
  return (
    <AppFrame>
      <main className="relative min-h-0 flex-1 overflow-y-auto">
        <Inbox surface="page" />
      </main>
    </AppFrame>
  );
}
