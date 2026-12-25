import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, vi } from "vitest";

/** Render the thread refetch while the other invalidations still hold up Resolve. */
export async function resolveInSheet(sheet: HTMLElement, renderResolved: () => void) {
  const pending = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", () => pending.promise);
  const button = within(sheet).getAllByRole("button", { name: "Resolve" })[0];
  if (!button) throw new Error("Missing Resolve button");
  act(() => button.focus());
  act(() => {
    fireEvent.click(button);
    // Simulate Chromium's focus loss before happy-dom stops accepting blur on a disabled button.
    button.blur();
  });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));
  expect(document.activeElement === document.body).toBe(true);
  // Radix repairs focus when the refetch removes nodes.
  renderResolved();
  await waitFor(() => expect(document.activeElement === sheet).toBe(true));
  await act(async () => pending.resolve(new Response(null, { status: 204 })));
  await screen.findByText("Thread resolved");
}
