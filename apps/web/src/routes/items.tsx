import { DoneQuery, ITEM_KINDS, type ItemQueryDefinition, ItemQueryRequest, LIMITS } from "@recense/contract";
import { type QueryClient, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError } from "../api/client.ts";
import { itemsQuery } from "../api/items.ts";
import { inboxQuery, tagsQuery } from "../api/queries.ts";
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
// A position belongs to one history entry (its key), never to a URL: a fresh visit to the same URL starts at the top.
// `latest` maps an Items URL to the entry last left for a review, so "Back to items" (a new entry) can find it.
type Store = { byEntry: Map<string, Position>; latest: Map<string, string> };
const positions = new WeakMap<QueryClient, Store>();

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
  const query = useInfiniteQuery(itemsQuery(definition, search));
  const tags = useQuery(tagsQuery());
  const inbox = useQuery(inboxQuery());
  const layout = useLayout();
  const navigate = useNavigate({ from: "/items" });
  const entryIndex = useLocation({ select: (location) => location.state.__TSR_index });
  const entryKey = useLocation({ select: (location) => location.state.__TSR_key }) ?? href;
  const returning = useLocation({ select: (location) => location.state.itemsReturn === true });
  const list = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  const first = query.data?.pages[0];
  const missing = query.error instanceof ApiError && query.error.status === 404 && query.error.code === "not_found";
  const broken = query.error instanceof ApiError && query.error.status === 400;
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];

  useWakeTimer([first?.wakeAt], () => void client.invalidateQueries({ queryKey: ["items"] }));
  const { refetch, fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } = query;
  const pages = query.data?.pages.length ?? 0;
  useEffect(() => {
    let lastFocus = -Infinity;
    function onFocus() {
      const now = performance.now();
      if (now - lastFocus < 1000) return;
      lastFocus = now;
      void refetch({ cancelRefetch: false });
    }
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refetch]);
  useLayoutEffect(() => {
    if (!first || restored.current) return;
    const store = positions.get(client);
    const saved =
      returning && !store?.byEntry.has(entryKey)
        ? store?.byEntry.get(store.latest.get(href) ?? "")
        : store?.byEntry.get(entryKey);
    if (saved && pages < Math.min(saved.pages, maxRestorePages) && hasNextPage) {
      if (!isFetching && !isFetchNextPageError) void fetchNextPage({ cancelRefetch: false });
      return;
    }
    restored.current = true;
    const scroller = list.current?.closest("main");
    if (scroller) {
      scroller.scrollTop = saved?.top ?? 0;
      if (saved)
        scroller
          .querySelector<HTMLElement>(`[data-inbox-row="${CSS.escape(saved.row)}"]`)
          ?.focus({ preventScroll: true });
    }
  }, [client, entryKey, returning, first, href, pages, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage]);
  const remember = (row: string) => {
    let store = positions.get(client);
    if (!store) {
      store = { byEntry: new Map(), latest: new Map() };
      positions.set(client, store);
    }
    store.latest.set(href, entryKey);
    store.byEntry.set(entryKey, { top: list.current?.closest("main")?.scrollTop ?? 0, row, pages });
  };
  if (broken) return <BrokenLink />;
  const change = (next: ItemQueryDefinition) =>
    navigate({ hash: encodeItemFilters(next), search: true, replace: true, resetScroll: false });
  const now = Date.now();
  // A failed refetch or "Load more" keeps the rows, the scroll position and the focused row; the failure sits beside them.
  const failure = (
    <div className="space-y-2 py-4">
      <p role="alert">Could not load items.</p>
      <Button onClick={() => void (isFetchNextPageError ? fetchNextPage() : refetch())}>Retry</Button>
    </div>
  );
  const refreshing = isFetching && !query.isFetchingNextPage;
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
      ) : query.isError && !missing && !query.data ? (
        failure
      ) : missing || items.length === 0 ? (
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
          {query.isError && !missing && failure}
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
          {query.isError && !missing && failure}
          {hasNextPage && (
            // Wait for a background refresh: fetchNextPage would cancel it and append to stale pages.
            <Button
              className="mt-4"
              loading={isFetching}
              onClick={() => {
                if (!refreshing) void fetchNextPage();
              }}
            >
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
  const definition = decodeItemFilters(location.hash);
  const term = ItemQueryRequest.shape.search.safeParse(search);
  return (
    <main className="relative min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-5 pt-8 pb-20">
        <p className="text-12 font-medium text-fg-3">Items</p>
        <h1 className="mb-4 text-24 font-semibold leading-(--lh-tight) tracking-(--tracking-tight)">All</h1>
        {definition && term.success && (items === undefined || items === "all") ? (
          <ItemList key={location.state.__TSR_index} definition={definition} search={term.data} href={location.href} />
        ) : (
          <BrokenLink />
        )}
      </div>
    </main>
  );
}
