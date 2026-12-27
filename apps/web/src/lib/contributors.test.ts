import { LIMITS, type ThreadView } from "@recense/contract";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  contributorKey,
  contributorOnly,
  contributorRows,
  countsByPlace,
  dismissed,
  opinionLabel,
  threadCounts,
  visibleThreads,
} from "./contributors.ts";
import { hiddenContributorsKey, useHiddenContributors } from "./use-contributor-filter.ts";

const first = { name: "Workshop", label: "Storage" };
const second = { name: "Workshop", label: "Routing" };
const third = { name: "Studio", label: "Storage" };
const target = { kind: "file", path: "new.txt" } as const;
const opinion = (contributor = first): ThreadView => ({
  id: crypto.randomUUID(),
  target,
  placement: { status: "placed", location: target },
  state: "open",
  createdOn: 1,
  comments: [
    { id: crypto.randomUUID(), author: "contributor", contributor, body: "Check the file", sent: false, sentOn: null },
  ],
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

test("only nonempty contributor threads count separately, even across grants", () => {
  const empty = { ...opinion(), comments: [] };
  const resolved: ThreadView = { ...opinion(), state: "resolved" };
  expect(contributorOnly(empty)).toBe(false);
  expect(dismissed(resolved)).toBe(true);
  const threads = [opinion(), opinion({ ...first }), opinion(second), resolved];
  const counts = threadCounts(threads);
  expect(counts).toEqual({ all: 0, open: 0, unsent: 0, opinions: { count: 3, contributors: 2 } });
  expect(opinionLabel({ count: 3, contributors: 2 })).toBe("3 from 2 contributors");
  expect(opinionLabel({ count: 3, contributors: 1 })).toBe("3 from a contributor");
  expect(contributorRows(threads, new Set()).rows.get(contributorKey(first))?.count).toBe(3);
});

test("place counts group threads without Map.groupBy", () => {
  const descriptor = Object.getOwnPropertyDescriptor(Map, "groupBy");
  try {
    Reflect.deleteProperty(Map, "groupBy");
    const skipped = opinion();
    const counts = countsByPlace([opinion(), opinion(second), skipped], (thread) =>
      thread === skipped ? null : "file",
    );
    expect([...counts]).toEqual([["file", { all: 0, open: 0, unsent: 0, opinions: { count: 2, contributors: 2 } }]]);
  } finally {
    if (descriptor) Object.defineProperty(Map, "groupBy", descriptor);
  }
});

test("batched contributor toggles keep both choices on screen and after reload", () => {
  const id = crypto.randomUUID();
  const { result } = renderHook(() => useHiddenContributors(id));
  act(() => {
    result.current.toggle(first);
    result.current.toggle(second);
  });
  const both = new Set([contributorKey(first), contributorKey(second)]);
  expect(result.current.hidden).toEqual(both);
  expect(renderHook(() => useHiddenContributors(id)).result.current.hidden).toEqual(both);
});

test("hiding a pair preserves the other contributors, reviewer and agent in mixed threads", () => {
  const mixed = opinion();
  mixed.comments.push(
    ...opinion(second).comments,
    { id: crypto.randomUUID(), author: "user", body: "Keep mine", sent: true, sentOn: 1 },
    { id: crypto.randomUUID(), author: "agent", body: "Done", sent: false, sentOn: null },
  );
  const hidden = new Set([contributorKey(first)]);
  const other = opinion(third);
  const dismissed: ThreadView = { ...opinion(second), state: "resolved" };
  const result = visibleThreads([opinion(), other, mixed, dismissed], hidden);
  expect(result.visible).toEqual([other, { ...mixed, comments: mixed.comments.slice(1) }]);
  expect(result.dismissedThreads).toEqual([dismissed]);
  expect(visibleThreads([mixed], hidden, mixed.id).visible).toEqual([mixed]);
  expect(mixed.comments).toHaveLength(4);
});

test("hidden contributors stay scoped to an item and storage evicts old choices", () => {
  const id = crypto.randomUUID();
  const old = crypto.randomUUID();
  const key = contributorKey(first);
  localStorage.setItem(
    hiddenContributorsKey,
    JSON.stringify(
      Array.from({ length: LIMITS.itemContributorComments }, (_, index) => [index ? crypto.randomUUID() : old, key]),
    ),
  );
  const { result } = renderHook(() => useHiddenContributors(id));
  expect(result.current.hidden.size).toBe(0);
  act(() => result.current.toggle(first));
  const stored = JSON.parse(localStorage.getItem(hiddenContributorsKey) ?? "null");
  expect(stored).toHaveLength(LIMITS.itemContributorComments);
  expect(stored.at(-1)).toEqual([id, key]);
  expect(stored).not.toContainEqual([old, key]);
  expect(renderHook(() => useHiddenContributors(id)).result.current.hidden.has(key)).toBe(true);
  expect(renderHook(() => useHiddenContributors(old)).result.current.hidden.size).toBe(0);
});

test.each(["{", "[12]", "unavailable"])("malformed or unavailable storage leaves filtering usable (%s)", (value) => {
  if (value === "unavailable")
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new Error("Disabled");
    });
  else localStorage.setItem(hiddenContributorsKey, value);
  const id = crypto.randomUUID();
  const { result } = renderHook(() => useHiddenContributors(id));
  expect(result.current.hidden.size).toBe(0);
  act(() => result.current.toggle(first));
  expect(result.current.hidden.has(contributorKey(first))).toBe(true);
  act(() => result.current.toggle(first));
  expect(result.current.hidden.size).toBe(0);
});
