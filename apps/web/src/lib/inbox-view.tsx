import {
  BUILT_IN_VIEWS,
  type InboxItem,
  ItemQueryRequest,
  type ItemView,
  isRunnableDefinition,
} from "@recense/contract";
import { hashKey, skipToken, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { itemsQuery } from "../api/items.ts";
import { knownViews, tagsQuery, viewsQuery } from "../api/queries.ts";
import { matchesItemQuery, referencesTag } from "./item-views.ts";
import { useItemPagination } from "./use-item-pagination.ts";
import { useWakeTimer } from "./wake-timer.ts";

const storageKey = "recense:inbox-view";
export function readInboxViewKey() {
  try {
    const key = localStorage.getItem(storageKey);
    if (key !== null) return key;
    const kind = localStorage.getItem("recense:inbox-kind");
    if (kind === "review") return "reviews";
    if (kind === "publish") return "pubs";
    return "all";
  } catch {
    return undefined;
  }
}

export type InboxSurface = "page" | "pane" | "sheet";
type InboxView = {
  filter: string;
  viewKey: string;
  open: Readonly<Record<string, boolean>>;
};

export function createInboxView() {
  let lastStoredKey = readInboxViewKey();
  let view: InboxView = { filter: "", viewKey: lastStoredKey ?? "all", open: {} };
  const listeners = new Set<() => void>();
  const scroll = new Map<InboxSurface, number>();
  function apply(patch: Partial<InboxView>) {
    view = { ...view, ...patch };
    for (const listener of listeners) listener();
  }
  return {
    syncStoredView() {
      const viewKey = readInboxViewKey();
      if (viewKey === undefined || viewKey === lastStoredKey) return;
      lastStoredKey = viewKey;
      if (viewKey !== view.viewKey) apply({ viewKey });
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => view,
    update(patch: Partial<InboxView> | ((view: InboxView) => Partial<InboxView>)) {
      const next = typeof patch === "function" ? patch(view) : patch;
      if (next.viewKey !== undefined) {
        try {
          localStorage.setItem(storageKey, next.viewKey);
          lastStoredKey = next.viewKey;
        } catch {}
      }
      apply(next);
    },
    scrollOf: (surface: InboxSurface) => scroll.get(surface) ?? 0,
    setScroll(surface: InboxSurface, top: number) {
      scroll.set(surface, top);
    },
  };
}

const InboxViewContext = createContext<ReturnType<typeof createInboxView> | null>(null);

export function InboxViewProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createInboxView);
  return <InboxViewContext.Provider value={store}>{children}</InboxViewContext.Provider>;
}

export function useInboxViewStore() {
  const store = useContext(InboxViewContext);
  if (!store) throw new Error("Missing inbox view provider");
  return store;
}

export function useInboxView() {
  const store = useInboxViewStore();
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  useLayoutEffect(() => store.syncStoredView(), [store]);
  const query = useQuery(viewsQuery());
  const views = knownViews(query);
  const view = (views ?? BUILT_IN_VIEWS).find(({ key }) => key === state.viewKey);
  const definition = view?.definition;
  const matches =
    view?.builtIn && view.key !== "all" && definition && isRunnableDefinition(definition)
      ? (item: InboxItem) => matchesItemQuery(item, definition.where)
      : undefined;
  const search = ItemQueryRequest.shape.search.safeParse(state.filter.trim() || undefined);
  return { ...state, views, view, matches, search, viewsQuery: query, updateView: store.update };
}

const inactiveSavedInboxKey = ["inactive-saved-inbox"];

export function useSavedInboxItems(view: ItemView | undefined, search?: string) {
  const definition = view && !view.builtIn && isRunnableDefinition(view.definition) ? view.definition : undefined;
  const tags = useQuery({ ...tagsQuery(), enabled: !!definition });
  const tagIds = definition && tags.data && new Set(tags.data.tags.map(({ id }) => id));
  const missingTag = !!tagIds && referencesTag(definition?.where, (id) => !tagIds.has(id));
  const [term, setTerm] = useState(search);
  const identity = hashKey([view?.key, definition]);
  const [previousIdentity, setPreviousIdentity] = useState(identity);
  if (previousIdentity !== identity) {
    setPreviousIdentity(identity);
    setTerm(search);
  }
  useEffect(() => {
    if (!definition || search === term) return;
    const timer = setTimeout(() => setTerm(search), 250);
    return () => clearTimeout(timer);
  }, [definition, search, term]);
  // Built-ins and unresolved views have no Items query to observe or keep in cache.
  const options = definition && itemsQuery(definition, term);
  const query = useInfiniteQuery(
    options
      ? {
          ...options,
          enabled: !missingTag,
          placeholderData: (data, previous) =>
            hashKey([definition]) === hashKey([previous?.queryKey[1]]) ? data : undefined,
        }
      : {
          queryKey: inactiveSavedInboxKey,
          queryFn: skipToken,
          initialPageParam: undefined,
          getNextPageParam: () => undefined,
        },
  );
  const { loadMore, refreshOnWake } = useItemPagination(options?.queryKey ?? inactiveSavedInboxKey, query);
  const pages = definition && !missingTag ? query.data?.pages : undefined;
  const missing = pages?.some((page) => page.missing);
  const rows = !missing && pages ? pages.flatMap((page) => page.items) : [];
  useWakeTimer([pages?.[0]?.wakeAt], refreshOnWake, "query");
  const partialTotal = !missing && pages?.at(-1)?.nextCursor ? pages[0]?.total : undefined;
  return {
    rows,
    partialTotal,
    missingTag,
    query,
    loadMore,
    hasMore: !missing && !missingTag && !!definition && query.hasNextPage,
  };
}

export function useInboxScroll(surface: InboxSurface, scroller: () => HTMLElement | null | undefined, ready: boolean) {
  const store = useInboxViewStore();
  const restored = useRef(false);
  const getScroller = useRef(scroller);
  useLayoutEffect(() => {
    if (!ready || restored.current) return;
    const element = getScroller.current();
    if (!element) return;
    element.scrollTop = store.scrollOf(surface);
    restored.current = true;
  }, [ready, store, surface]);
  useEffect(() => {
    const element = getScroller.current();
    if (!element) return;
    const remember = () => store.setScroll(surface, element.scrollTop);
    element.addEventListener("scroll", remember, { passive: true });
    return () => element.removeEventListener("scroll", remember);
  }, [store, surface]);
}
