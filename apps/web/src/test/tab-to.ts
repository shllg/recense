import { act, fireEvent } from "@testing-library/react";

// Happy DOM does not perform the browser's default Tab focus change.
export function tabTo(control: HTMLElement) {
  fireEvent.keyDown(document, { key: "Tab" });
  act(() => control.focus());
  fireEvent.keyUp(control, { key: "Tab" });
}
