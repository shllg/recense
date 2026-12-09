import {
  BUILT_IN_VIEWS,
  DoneQuery,
  ITEM_KINDS,
  type ItemQueryDefinition,
  ItemQueryRequest,
  type ItemView,
  isRunnableDefinition,
  LIMITS,
} from "@recense/contract";
import {
  hashKey,
  type QueryClient,
  useInfiniteQuery,
  useIsMutating,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { ApiError } from "../api/client.ts";
import { itemsQuery } from "../api/items.ts";
import { viewUpdateKey } from "../api/mutations.ts";
import { inboxQuery, knownViews, tagsQuery, viewsQuery } from "../api/queries.ts";
import { ReviewRow } from "../components/inbox/ReviewRow.tsx";
import { RowMenuProvider } from "../components/inbox/RowMenu.tsx";
import { ItemFilters } from "../components/items/ItemFilters.tsx";
import { ItemsViewHeading } from "../components/items/ItemsViewHeading.tsx";
import { Button } from "../components/ui/Button.tsx";
import { Menu } from "../components/ui/Menu.tsx";
import { TextField } from "../components/ui/TextField.tsx";
import { plural } from "../lib/count.ts";
import { decodeItemFilters } from "../lib/item-filters.ts";
import { allItems, encodeItemFilters, validateItemsSearch } from "../lib/item-query-url.ts";
import { findReferencedTag } from "../lib/item-views.ts";
import { useLayout } from "../lib/layout.ts";
import { useItemPagination } from "../lib/use-item-pagination.ts";
import { useWakeTimer } from "../lib/wake-timer.ts";

type Position = { top: number; row: string; pages: number };
// Limit automatic recovery to the largest bounded view (10,000 rows).
const maxRestorePages = Math.ceil(LIMITS.itemQueryMaxItems / LIMITS.itemQueryPage);
const positions = new WeakMap<QueryClient, Map<string, Position>>();
const followedByRefresh = new WeakSet<Promise<unknown>>();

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

function ItemList({
  definition,
  search,
  href,
  revision,
  view,
  views,
}: {
  view: ItemView;
  views: ItemView[] | undefined;
  definition: ItemQueryDefinition;
  search?: string;
  href: string;
  revision?: number;
}) {
  const client = useQueryClient();
  const options = itemsQuery(definition, search);
  const { queryKey } = options;
  const tags = useQuery(tagsQuery());
  const tagIds = tags.data && new Set(tags.data.tags.map(({ id }) => id));
  const deletedTag = tagIds && findReferencedTag(definition.where, (id) => !tagIds.has(id));
  const query = useInfiniteQuery({ ...options, enabled: !deletedTag });
  const pagination = useItemPagination(queryKey, query);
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
  const missing = !!deletedTag || query.data?.pages.some((page) => page.missing);
  const broken = !deletedTag && query.error instanceof ApiError && query.error.status === 400;
  const items = missing ? [] : (query.data?.pages.flatMap((page) => page.items) ?? []);

  const { fetchNextPage, hasNextPage, isFetching } = query;
  const pages = query.data?.pages.length ?? 0;
  const refresh = useEffectEvent((reason: "focus" | "wake") => {
    if (deletedTag) return;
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
      if (!isFetching && pagination.ready()) void fetchNextPage({ cancelRefetch: false });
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
  const stored = hashKey([view.definition]);
  const dirty = revision !== undefined && hashKey([definition]) !== stored;
  const updating = useIsMutating({ mutationKey: viewUpdateKey(view.key) });
  useEffect(() => {
    if (revision === undefined || dirty || updating) return;
    // The mutation can finish before the query observer renders the replacement definition.
    if (
      client.getQueryData(viewsQuery().queryKey)?.views !== views ||
      client.isMutating({ mutationKey: viewUpdateKey(view.key) })
    )
      return;
    void navigate({ search: true, hash: "", replace: true, resetScroll: false });
  }, [client, dirty, navigate, revision, updating, view.key, views]);
  function change(next: ItemQueryDefinition, clearSearch = false) {
    return navigate({
      hash: encodeItemFilters(next, revision ?? view.revision ?? undefined),
      search: { items: view.builtIn ? undefined : view.key, search: clearSearch ? undefined : search },
      replace: true,
      resetScroll: false,
    });
  }
  const now = Date.now();
  // A failed refetch or "Load more" keeps the rows, the scroll position and the focused row; the failure sits beside them.
  const failure = (
    <div className="space-y-2 py-4">
      <p role="alert">Could not load items.</p>
      <Button onClick={pagination.retry}>Retry</Button>
    </div>
  );
  const choices = {
    kind: ITEM_KINDS.map(({ key, label }) => ({ id: key, name: label })),
    tag: tags.data?.tags,
    group: inbox.data?.groups ?? [],
    machine: first?.machines ?? [],
    project: first?.projects.map((name) => ({ id: name, name })) ?? [],
  };
  return (
    <>
      <ItemsViewHeading
        key={view.key}
        view={view}
        preferencesReady={views !== undefined}
        editor={{ definition, choices, revision, dirty }}
      />
      {broken ? (
        <BrokenLink />
      ) : (
        <div ref={list} data-row-menu-surface>
          <ItemFilters definition={definition} change={change} choices={choices} deletedTag={deletedTag} />
          <p className="mt-2 mb-4 text-13 text-fg-3">
            {definition.sort === "created" ? "Recently created" : "Recently updated"} ·{" "}
            {definition.limit === null ? "No limit" : `At most ${definition.limit} ${plural(definition.limit, "item")}`}
          </p>
          {/* A new visit discards any pending search. Replacing filters or search keeps the field mounted. */}
          <ItemSearch key={entryIndex} search={search} count={missing ? 0 : first?.total} />
          {!deletedTag && query.isPending ? (
            <p role="status">Loading items…</p>
          ) : !deletedTag && query.isError && !query.data ? (
            failure
          ) : items.length === 0 ? (
            <div className="space-y-2 py-4">
              <p>No items match these filters.</p>
              <Button
                onClick={() => {
                  // Clearing starts a fresh list: top of the page, no old row.
                  list.current?.closest("main")?.scrollTo({ top: 0 });
                  void change(allItems, true);
                }}
              >
                Clear filters
              </Button>
              {!deletedTag && query.isError && failure}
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
              {!deletedTag && query.isError && failure}
              {hasNextPage && (
                <Button className="mt-4" loading={isFetching} onClick={pagination.loadMore}>
                  Load more
                </Button>
              )}
            </RowMenuProvider>
          )}
        </div>
      )}
    </>
  );
}

function UnavailableView({
  message,
  views,
  currentKey,
}: {
  message: string;
  views: readonly ItemView[];
  currentKey?: string;
}) {
  return (
    <div className="space-y-2 py-4">
      <p role="alert">{message}</p>
      <Menu
        label="Choose another view"
        align="left"
        trigger={<Button>Choose another view</Button>}
        items={views
          .filter((view) => !view.hidden && view.key !== currentKey)
          .map(({ name, key }) => ({
            label: name,
            asChild: true,
            children: (
              <Link to="/items" search={{ items: key }}>
                <bdi className="truncate">{name}</bdi>
              </Link>
            ),
          }))}
      />
    </div>
  );
}

function UnavailableDraftHeading({
  view,
  draftName,
  definition,
  preferencesReady,
}: {
  view?: ItemView;
  draftName?: string;
  definition: ItemQueryDefinition;
  preferencesReady: boolean;
}) {
  const tags = useQuery(tagsQuery());
  const inbox = useQuery(inboxQuery());
  const candidates = useInfiniteQuery(itemsQuery({ ...allItems, limit: 1 })).data?.pages[0];
  const machines = new Map(candidates?.machines.map((machine) => [machine.id, machine]));
  const projects = new Set(candidates?.projects);
  for (const { origin, project } of inbox.data?.items ?? []) {
    machines.set(origin.id, origin);
    if (project) projects.add(project);
  }
  const choices = {
    kind: ITEM_KINDS.map(({ key, label }) => ({ id: key, name: label })),
    tag: tags.data?.tags,
    group: inbox.data?.groups ?? [],
    machine: [...machines.values()],
    project: [...projects].map((name) => ({ id: name, name })),
  };
  return (
    <ItemsViewHeading
      view={view}
      draftName={draftName}
      preferencesReady={preferencesReady}
      editor={{ definition, choices, dirty: true }}
    />
  );
}

function ItemsContent() {
  const location = useLocation();
  // The key and its draft must come from the same history entry, including during Back.
  const { items, search } = validateItemsSearch(location.search);
  const query = useQuery(viewsQuery());
  const views = knownViews(query);
  const view = (views ?? BUILT_IN_VIEWS).find(({ key }) => key === (items ?? "all"));
  const draft = decodeItemFilters(location.hash);
  const term = ItemQueryRequest.shape.search.safeParse(search);
  const preferencesReady = views !== undefined;
  const allView = views?.find(({ key }) => key === "all") ?? BUILT_IN_VIEWS[0];
  const headingView = view && (!location.hash || !view.builtIn) ? view : allView;
  const viewProps = { view: headingView, preferencesReady };
  const [lastView, setLastView] = useState(view && { key: view.key, name: view.name });
  if (view && (view.key !== lastView?.key || view.name !== lastView.name)) {
    setLastView({ key: view.key, name: view.name });
  }
  const draftName = lastView?.key === items ? lastView?.name : undefined;
  let problem: ReactNode;
  let unavailable: string | undefined;
  if (!term.success || (location.hash && !draft)) {
    problem = <BrokenLink />;
  } else if (!view) {
    if (!preferencesReady && !query.isError) {
      problem = <p role="status">Loading views…</p>;
    } else if (!preferencesReady && query.isError) {
      problem = (
        <div className="space-y-2 py-4">
          <p role="alert">Could not load views.</p>
          <Button onClick={() => void query.refetch()}>Retry</Button>
        </div>
      );
    } else {
      unavailable = "This view is unavailable.";
    }
  } else if (!isRunnableDefinition(view.definition)) {
    unavailable = "This view needs a newer recense.";
  } else if (draft && (draft.revision === undefined) !== view.builtIn) {
    // A named draft can only be saved against the revision it actually started from.
    problem = <BrokenLink />;
  } else {
    return (
      <ItemList
        key={location.state.__TSR_index}
        view={headingView}
        views={views}
        definition={draft?.definition ?? view.definition}
        revision={draft?.revision}
        search={term.data}
        href={location.href}
      />
    );
  }
  return (
    <>
      {unavailable && items && draft?.revision !== undefined ? (
        <UnavailableDraftHeading
          key={`${items}/${view ? "newer" : "missing"}`}
          view={view}
          draftName={draftName}
          definition={draft.definition}
          preferencesReady={preferencesReady}
        />
      ) : (
        <ItemsViewHeading key={headingView.key} {...viewProps} />
      )}
      {unavailable ? <UnavailableView views={views ?? []} currentKey={items} message={unavailable} /> : problem}
    </>
  );
}

export function ItemsPage() {
  return (
    <main className="relative min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[760px] px-5 pt-8 pb-[calc(5rem+env(safe-area-inset-bottom))]">
        <p className="text-12 font-medium text-fg-3">Items</p>
        <ItemsContent />
      </div>
    </main>
  );
}
