import {
  BUILT_IN_VIEWS,
  DoneQuery,
  ITEM_KINDS,
  type ItemQueryDefinition,
  ItemQueryRequest,
  isRunnableDefinition,
  LIMITS,
} from "@recense/contract";
import { type QueryClient, type QueryKey, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { ApiError } from "../api/client.ts";
import { itemsQuery } from "../api/items.ts";
import { inboxQuery, tagsQuery, viewsQuery } from "../api/queries.ts";
import { ReviewRow } from "../components/inbox/ReviewRow.tsx";
import { RowMenuProvider } from "../components/inbox/RowMenu.tsx";
import { ItemFilters } from "../components/items/ItemFilters.tsx";
import { Button } from "../components/ui/Button.tsx";
import { TextField } from "../components/ui/TextField.tsx";
import { plural } from "../lib/count.ts";
import { decodeItemFilters } from "../lib/item-filters.ts";
import { encodeItemFilters } from "../lib/item-query-url.ts";
import { useLayout } from "../lib/layout.ts";
import { useWakeTimer } from "../lib/wake-timer.ts";

type Position = { top: number; row: string; pages: number };
// Limit automatic recovery to the largest bounded view (10,000 rows).
const maxRestorePages = Math.ceil(LIMITS.itemQueryMaxItems / LIMITS.itemQueryPage);
const positions = new WeakMap<QueryClient, Map<string, Position>>();
const followedByRefresh = new WeakSet<Promise<unknown>>();

function pageState(client: QueryClient, queryKey: QueryKey) {
  if (client.isFetching({ queryKey, exact: true })) return "busy";
  const state = client.getQueryState(queryKey);
  if (state?.status !== "error") return "ready";
  return state.fetchMeta?.fetchMore?.direction === "forward" ? "nextFailed" : "stale";
}

function BrokenLink() {
  return (
    <div className="space-y-2 py-4">
      <p role="alert">This filter link cannot be opened.</p>
      <Button asChild>
        <Link to="/items" replace>
          Open all items
        </Link>
      </Button>
    </div>
  );
}

function ItemSearch({ search, count }: { search?: string; count?: number }) {
  const navigate = useNavigate({ from: "/items" });
  const [draft, setDraft] = useState(search ?? "");
  const [previousSearch, setPreviousSearch] = useState(search);
  if (previousSearch !== search) {
    setPreviousSearch(search);
    if (draft.trim() !== (search ?? "")) setDraft(search ?? "");
  }
  const { success: valid, data: term } = DoneQuery.shape.q.safeParse(draft.trim() || undefined);
  useEffect(() => {
    if (!valid || term === search) return;
    const timer = setTimeout(() => {
      void navigate({ search: (prev) => ({ ...prev, search: term }), hash: true, replace: true, resetScroll: false });
    }, 250);
    return () => clearTimeout(timer);
  }, [navigate, search, term, valid]);
  return (
    <div className="mb-3 flex items-center gap-3">
      <TextField
        className="min-w-0 flex-1"
        type="search"
        aria-label="Search items"
        placeholder="Search items"
        icon={Search}
        value={draft}
        maxLength={LIMITS.doneQueryChars}
        error={valid ? undefined : `Use at most ${LIMITS.doneQueryWords} words.`}
        onChange={(event) => setDraft(event.target.value)}
      />
      <span role="status" aria-live="polite" className="text-13 text-fg-3 tabular-nums">
        {count !== undefined ? `${count} ${plural(count, "item")}` : ""}
      </span>
    </div>
  );
}

function ItemList({ definition, search, href }: { definition: ItemQueryDefinition; search?: string; href: string }) {
  const client = useQueryClient();
  const options = itemsQuery(definition, search);
  const { queryKey } = options;
  const query = useInfiniteQuery(options);
  const tags = useQuery(tagsQuery());
  const inbox = useQuery(inboxQuery());
  const layout = useLayout();
  const navigate = useNavigate({ from: "/items" });
  const entryIndex = useLocation({ select: (location) => location.state.__TSR_index });
  const entryKey = useLocation({ select: (location) => location.state.__TSR_key ?? location.state.key });
  const originKey = useLocation({ select: (location) => location.state.itemsOriginKey });
  const list = useRef<HTMLDivElement>(null);
  const restoreDone = useRef(false);
  const itemsFocus = useLocation({ select: (location) => location.state.itemsFocus });
  useLayoutEffect(() => {
    if (!itemsFocus || !list.current || restoreDone.current) return;
    const chip =
      itemsFocus === "condition" && list.current.querySelector<HTMLButtonElement>("[data-editable-condition]");
    (chip || list.current.querySelector<HTMLButtonElement>("[data-add-filter]"))?.focus();
    restoreDone.current = true;
    void navigate({
      replace: true,
      resetScroll: false,
      search: true,
      hash: true,
      state: ({ itemsFocus: _consumed, ...state }) => state,
    });
  }, [itemsFocus, navigate]);
  const first = query.data?.pages[0];
  const missing = query.data?.pages.some((page) => page.missing);
  const broken = query.error instanceof ApiError && query.error.status === 400;
  const items = missing ? [] : (query.data?.pages.flatMap((page) => page.items) ?? []);

  const { refetch, fetchNextPage, hasNextPage, isFetching } = query;
  const pages = query.data?.pages.length ?? 0;
  const refresh = useEffectEvent((reason: "focus" | "wake") => {
    // Keep the follow-up on this list even if the observer switches filters.
    const activeList = { queryKey, exact: true, type: "active" } as const;
    const cached = client.getQueryCache().find(activeList);
    const refetchPages = () => client.refetchQueries(activeList, { cancelRefetch: false });
    const running = cached?.promise;
    if (running && (reason === "focus" || cached.state.fetchMeta?.fetchMore?.direction === "forward")) {
      // Focus needs a post-focus read. A wake only has to follow an append.
      if (!followedByRefresh.has(running)) {
        followedByRefresh.add(running);
        void running.then(refetchPages, refetchPages);
      }
    } else {
      void refetchPages();
    }
  });
  useWakeTimer([first?.wakeAt], () => {
    void client.invalidateQueries({ queryKey: ["items"], refetchType: "none" });
    refresh("wake");
  });
  useEffect(() => {
    let lastFocus = -Infinity;
    function onFocus() {
      const now = performance.now();
      if (now - lastFocus < 1000) return;
      lastFocus = now;
      refresh("focus");
    }
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
  useLayoutEffect(() => {
    if (!first || restoreDone.current) return;
    const store = positions.get(client);
    // Browser Back restores this entry. A new "Back to items" entry starts at its review's origin.
    const saved = store?.get(entryKey ?? "") ?? store?.get(originKey ?? "");
    // A missing filter reference can return on a later refresh.
    if (saved && missing) return;
    if (saved && pages < Math.min(saved.pages, maxRestorePages) && hasNextPage) {
      // On mount the observer can already be expecting a refresh before it subscribes.
      if (!isFetching && pageState(client, queryKey) === "ready") void fetchNextPage({ cancelRefetch: false });
      return;
    }
    restoreDone.current = true;
    const scroller = list.current?.closest("main");
    if (scroller) {
      scroller.scrollTop = saved?.top ?? 0;
      if (saved)
        scroller
          .querySelector<HTMLElement>(`[data-inbox-row="${CSS.escape(saved.row)}"]`)
          ?.focus({ preventScroll: true });
    }
  });
  useLayoutEffect(() => {
    if (restoreDone.current) return;
    const controller = new AbortController();
    const cancelRestore = () => {
      restoreDone.current = true;
      controller.abort();
    };
    for (const event of ["pointerdown", "wheel", "touchstart", "touchmove", "keydown"]) {
      window.addEventListener(event, cancelRestore, { capture: true, passive: true, signal: controller.signal });
    }
    return () => controller.abort();
  });
  const remember = (row: string) => {
    if (!entryKey) return;
    let store = positions.get(client);
    if (!store) {
      store = new Map();
      positions.set(client, store);
    }
    store.set(entryKey, { top: list.current?.closest("main")?.scrollTop ?? 0, row, pages });
  };
  if (broken) return <BrokenLink />;
  const change = (next: ItemQueryDefinition) =>
    navigate({ hash: encodeItemFilters(next), search: { search }, replace: true, resetScroll: false });
  function retry() {
    const state = pageState(client, queryKey);
    if (state === "busy") return;
    if (state === "nextFailed") void fetchNextPage({ cancelRefetch: false });
    else void refetch({ cancelRefetch: false });
  }
  async function loadMore() {
    const state = pageState(client, queryKey);
    if (state === "busy") return;
    if (state === "stale") {
      const refreshed = await refetch({ cancelRefetch: false });
      if (!refreshed.isSuccess || !refreshed.data.pages.at(-1)?.nextCursor) return;
      // The observer can switch filters while the refresh is in flight.
      if (refreshed.data !== client.getQueryData(queryKey) || pageState(client, queryKey) !== "ready") return;
    }
    await fetchNextPage({ cancelRefetch: false });
  }
  const now = Date.now();
  // A failed refetch or "Load more" keeps the rows, the scroll position and the focused row; the failure sits beside them.
  const failure = (
    <div className="space-y-2 py-4">
      <p role="alert">Could not load items.</p>
      <Button onClick={retry}>Retry</Button>
    </div>
  );
  return (
    <div ref={list} data-row-menu-surface>
      <ItemFilters
        definition={definition}
        change={change}
        choices={{
          kind: ITEM_KINDS.map(({ key, label }) => ({ id: key, name: label })),
          tag: tags.data?.tags ?? [],
          group: inbox.data?.groups ?? [],
          machine: first?.machines ?? [],
          project: first?.projects.map((name) => ({ id: name, name })) ?? [],
        }}
      />
      <p className="mt-2 mb-4 text-13 text-fg-3">
        {definition.sort === "created" ? "Recently created" : "Recently updated"} ·{" "}
        {definition.limit === null ? "No limit" : `At most ${definition.limit} ${plural(definition.limit, "item")}`}
      </p>
      {/* A new visit discards any pending search. Replacing filters or search keeps the field mounted. */}
      <ItemSearch key={entryIndex} search={search} count={missing ? 0 : first?.total} />
      {query.isPending ? (
        <p role="status">Loading items…</p>
      ) : query.isError && !query.data ? (
        failure
      ) : items.length === 0 ? (
        <div className="space-y-2 py-4">
          <p>No items match these filters.</p>
          <Button
            onClick={() => {
              // Clearing starts a fresh list: top of the page, no old row.
              list.current?.closest("main")?.scrollTo({ top: 0 });
              void navigate({ to: "/items", search: {}, hash: "", replace: true });
            }}
          >
            Clear filters
          </Button>
          {query.isError && failure}
        </div>
      ) : (
        <RowMenuProvider items={items}>
          <ul className="m-0 list-none p-0">
            {items.map((review) => (
              <ReviewRow
                key={review.id}
                review={review}
                now={now}
                jumpBinding={null}
                pinned={review.pinnedAt !== null}
                tagLimit={layout === "phone" ? 1 : 3}
                itemsOrigin={href}
                onOpen={() => remember(review.id)}
              />
            ))}
          </ul>
          {query.isError && failure}
          {hasNextPage && (
            <Button className="mt-4" loading={isFetching} onClick={loadMore}>
              Load more
            </Button>
          )}
        </RowMenuProvider>
      )}
    </div>
  );
}

export function ItemsPage() {
  const location = useLocation();
  const { items, search } = useSearch({ from: "/items" });
  const views = useQuery({ ...viewsQuery(), enabled: items !== undefined });
  const view = (views.data?.views ?? BUILT_IN_VIEWS).find(({ key }) => key === items);
  const unknown = items !== undefined && !view;
  const definition = !location.hash && view ? view.definition : decodeItemFilters(location.hash);
  const term = ItemQueryRequest.shape.search.safeParse(search);
  return (
    <main className="relative min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-5 pt-8 pb-20">
        <p className="text-12 font-medium text-fg-3">Items</p>
        <h1 className="mb-4 text-24 font-semibold leading-(--lh-tight) tracking-(--tracking-tight)">
          {(!location.hash && view?.name) || "All"}
        </h1>
        {unknown && views.isPlaceholderData ? (
          <p role="status">Loading views…</p>
        ) : unknown && views.isError && !views.data ? (
          <div className="space-y-2 py-4">
            <p role="alert">Could not load views.</p>
            <Button onClick={() => void views.refetch()}>Retry</Button>
          </div>
        ) : definition && isRunnableDefinition(definition) && term.success && !unknown ? (
          <ItemList key={location.state.__TSR_index} definition={definition} search={term.data} href={location.href} />
        ) : (
          <BrokenLink />
        )}
      </div>
    </main>
  );
}
