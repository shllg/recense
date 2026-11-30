import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";

export async function selectReviewAction(label: string) {
  const trigger = await screen.findByRole("button", { name: "More review actions" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const item = await screen.findByRole("menuitem", { name: label });
  await waitFor(() => expect(item.getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(item);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  return trigger;
}
