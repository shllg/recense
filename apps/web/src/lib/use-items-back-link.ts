import { useLocation, useRouter } from "@tanstack/react-router";
import { validateItemsSearch } from "./item-query-url.ts";

export function useItemsBackLink(inReview = true) {
  const router = useRouter();
  const itemsOrigin = useLocation({ select: (location) => location.state.itemsOrigin });
  const itemsOriginKey = useLocation({ select: (location) => location.state.itemsOriginKey });
  const origin =
    inReview && itemsOrigin && /^\/items\/?(?:[?#]|$)/.test(itemsOrigin)
      ? new URL(itemsOrigin, window.location.origin)
      : null;
  return (
    origin && {
      to: "/items" as const,
      search: validateItemsSearch(router.options.parseSearch(origin.search)),
      hash: origin.hash.slice(1),
      // The way back is a new entry; it finds the position of the entry the reader left.
      state: { itemsOriginKey },
    }
  );
}
