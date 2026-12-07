import { expect, test } from "vitest";
import { ownerQueue } from "./owner-queue.ts";

test("aborting a waiter frees a place while the first read is still running", async () => {
  const acquire = ownerQueue("link_read_busy");
  const release = await acquire("owner");
  const controller = new AbortController();
  const abandoned = acquire("owner", controller.signal);
  const second = acquire("owner");
  await expect(acquire("owner")).rejects.toMatchObject({ code: "rate_limited" });
  controller.abort();
  const third = acquire("owner");
  const order: number[] = [];
  const admitted = Promise.allSettled(
    [second, third].map(async (wait, index) => {
      const finish = await wait;
      order.push(index);
      finish();
    }),
  );
  release();
  await expect(abandoned).rejects.toThrow();
  expect((await admitted).map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
  expect(order).toEqual([0, 1]);
});
