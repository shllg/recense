import { ApiError } from "./errors.ts";

/** Wait for the owner's current request before opening a database read or loading blobs. */
export function ownerQueue(busy: "download_busy" | "link_read_busy", maxWaiting = 2) {
  const queues = new Map<string, (() => void)[]>();
  return async (ownerId: string, signal?: AbortSignal): Promise<() => void> => {
    if (signal?.aborted) throw new ApiError("invalid_request");
    const queue = queues.get(ownerId);
    if (queue) {
      if (queue.length >= maxWaiting) throw new ApiError("rate_limited", busy);
      await new Promise<void>((resolve, reject) => {
        const admit = () => {
          signal?.removeEventListener("abort", cancel);
          resolve();
        };
        const cancel = () => {
          queue.splice(queue.indexOf(admit), 1);
          reject(new ApiError("invalid_request"));
        };
        queue.push(admit);
        signal?.addEventListener("abort", cancel, { once: true });
      });
    } else queues.set(ownerId, []);
    return () => {
      const next = queues.get(ownerId)?.shift();
      if (next) next();
      else queues.delete(ownerId);
    };
  };
}
