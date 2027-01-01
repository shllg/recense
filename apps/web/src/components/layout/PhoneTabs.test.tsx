import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { ReviewSearch } from "../../router.tsx";
import { PhoneTabs } from "./PhoneTabs.tsx";

vi.mock("@tanstack/react-router", () => ({ Link: () => null }));

afterEach(cleanup);

test.each([
  [undefined, "auto-cols-fr", "auto-cols-[minmax(var(--touch-min),auto)]"],
  [0, "auto-cols-[minmax(var(--touch-min),auto)]", "auto-cols-fr"],
  [2, "auto-cols-[minmax(var(--touch-min),auto)]", "auto-cols-fr"],
])("the tab columns follow their content only with a Questions tab (open=%s)", (openQuestions, columns, other) => {
  render(
    <PhoneTabs
      id="review"
      idBase="reading"
      search={{} as ReviewSearch}
      hasDocs
      hasWriteup
      hasDiff
      openQuestions={openQuestions}
    />,
  );
  const nav = screen.getByRole("navigation", { name: "Review tabs" });
  expect(nav.classList.contains(columns)).toBe(true);
  expect(nav.classList.contains(other)).toBe(false);
});
