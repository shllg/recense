import { expect, test } from "vitest";
import { formatBytes } from "./bytes.ts";

test("file sizes use decimal units with at most one decimal place", () => {
  expect([0, 999, 1000, 1_234_567, 5_000_000_000, 2_500_000_000_000].map(formatBytes)).toEqual([
    "0 B",
    "999 B",
    "1 KB",
    "1.2 MB",
    "5 GB",
    "2.5 TB",
  ]);
});
