import { fireEvent, screen } from "@testing-library/react";

export async function chooseInboxView(name: string) {
  const button = await screen.findByRole("button", { name: /^Switch view, / });
  if (button.getAttribute("aria-haspopup") === "dialog") {
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("radio", { name }));
  } else {
    fireEvent.keyDown(button, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name }));
  }
}
