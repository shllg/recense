import type { ReviewView } from "@recense/contract";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useCallback, useMemo, useState } from "react";
import { revisionQuery } from "../api/queries.ts";
import { validateReviewSearch } from "../router.tsx";
import { useLinkLanding } from "./use-link-landing.ts";

export function useReviewAddress(routeId: string, review: ReviewView, published: number) {
  // Read search and hash from one location: route matches can lag during navigation.
  const router = useRouter();
  const liveLocation = useLocation();
  const ownsAddress = useCallback(
    (pathname: string) => {
      const [, rawParams, foundRoute] = router.getMatchedRoutes(pathname);
      return foundRoute?.id === "/r/$reviewId" && rawParams.reviewId === routeId && rawParams["**"] === undefined;
    },
    [router, routeId],
  );
  const isOwnLocation = ownsAddress(liveLocation.pathname);
  const [lastOwnLocation, setLastOwnLocation] = useState(() => (isOwnLocation ? liveLocation : undefined));
  if (isOwnLocation && lastOwnLocation !== liveLocation) setLastOwnLocation(liveLocation);
  const location = isOwnLocation ? liveLocation : lastOwnLocation;
  const address = useMemo(() => validateReviewSearch(location?.search ?? {}), [location?.search]);
  const hash = location?.hash ?? "";
  const addressedThreadId = useMemo(() => {
    try {
      const decoded = decodeURIComponent(hash);
      return decoded.startsWith("thread-") ? decoded.slice(7) || undefined : undefined;
    } catch {
      return undefined;
    }
  }, [hash]);
  const [initialRevision] = useState(review.newestRevision);
  const seq = address.rev ?? initialRevision;
  const query = useQuery(revisionQuery(review.id, seq));
  const landing = useLinkLanding(
    review.id,
    query.data,
    Math.max(published, review.newestRevision),
    address,
    hash,
    isOwnLocation ? location?.href : undefined,
  );
  // The landing needs the path at copy time. Subsequent navigation carries the doc on screen.
  const spotPath = landing.spotDoc?.path;
  const search = useMemo(
    () => (spotPath && spotPath !== address.doc ? { ...address, doc: spotPath } : address),
    [address, spotPath],
  );
  return {
    router,
    liveLocation,
    ownsAddress,
    isOwnLocation,
    location,
    hash,
    addressedThreadId,
    initialRevision,
    seq,
    query,
    landing,
    search,
  };
}

export type ReviewAddress = ReturnType<typeof useReviewAddress>;
