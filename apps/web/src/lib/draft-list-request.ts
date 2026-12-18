const listeners = new Set<() => void>();
let request: { reviewId: string; time: number } | undefined;

function notify() {
  for (const listener of listeners) listener();
}

export function requestDraftList(reviewId: string) {
  request = { reviewId, time: performance.now() };
  notify();
}

export function subscribeDraftListRequests(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function pendingDraftList(reviewId: string) {
  return request?.reviewId === reviewId && performance.now() - request.time < 2000;
}

export function takeDraftListRequest(reviewId: string) {
  if (request?.reviewId !== reviewId) return false;
  const fresh = pendingDraftList(reviewId);
  request = undefined;
  notify();
  return fresh;
}
