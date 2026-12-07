import { ApiError } from "./errors.ts";

/** Wait for the owner's current request before opening a database read or loading blobs. */
export function ownerQueue(busy: "download_busy" | "link_read_busy") {
  const queues = new Map<string, (() => void)[]>();
  return async (ownerId: string): Promise<() => void> => {
    const queue = queues.get(ownerId);
    if (queue) {
      if (queue.length >= 2) throw new ApiError("rate_limited", busy);
      await new Promise<void>((resolve) => queue.push(resolve));
    } else queues.set(ownerId, []);
    return () => {
      const next = queues.get(ownerId)?.shift();
      if (next) next();
      else queues.delete(ownerId);
    };
  };
}
