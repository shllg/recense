import { expect, test } from "vitest";
import { BUILT_IN_VIEWS, ItemView } from "./item-views.ts";

test("the built-in views have stable keys in display order and valid definitions", () => {
  expect(BUILT_IN_VIEWS.map((view) => view.key)).toEqual(["all", "reviews", "pubs"]);
  for (const view of BUILT_IN_VIEWS) {
    expect(view.key).toMatch(/^[a-z]+$/);
    expect(ItemView.parse(view)).toEqual(view);
  }
});
