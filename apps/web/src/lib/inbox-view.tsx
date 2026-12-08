import {
  BUILT_IN_VIEWS,
  type InboxItem,
  ItemQueryRequest,
  type ItemView,
  isRunnableDefinition,
} from "@recense/contract";
import { useQuery } from "@tanstack/react-query";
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
import { viewsQuery } from "../api/queries.ts";
import { matchesItemQuery } from "./item-views.ts";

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

function useInboxViewStore() {
  const store = useContext(InboxViewContext);
  if (!store) throw new Error("Missing inbox view provider");
  return store;
}

export function useInboxView() {
  const store = useInboxViewStore();
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  useLayoutEffect(() => store.syncStoredView(), [store]);
  const query = useQuery(viewsQuery());
  const views: readonly ItemView[] = query.data?.views ?? BUILT_IN_VIEWS;
  const view: ItemView = views.find(({ key }) => key === state.viewKey) ?? BUILT_IN_VIEWS[0];
  const { definition } = view;
  const matches =
    view.key === "all"
      ? undefined
      : (item: InboxItem) => isRunnableDefinition(definition) && matchesItemQuery(item, definition.where);
  const search = ItemQueryRequest.shape.search.safeParse(state.filter.trim() || undefined);
  return { ...state, views, view, matches, search, updateView: store.update };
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
