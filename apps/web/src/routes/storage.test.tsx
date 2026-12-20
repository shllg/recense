import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../App.tsx";

const id = "11111111-1111-4111-8111-111111111111";
const storage = {
  files: { recordings: 2_000_000_000, images: 4_000_000, other: 900 },
  databaseBytes: 120_000_000,
  backupBytes: 32_000,
  totalBytes: 2_124_032_900,
  largestReviews: [
    { id, title: "Synthetic walkthrough", bytes: 1_230_000_000, binned: false },
    { id: "22222222-2222-4222-8222-222222222222", title: "Older review", bytes: 90_000, binned: true },
  ],
};

let client: QueryClient;
afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

function setup(initial = "/settings/storage", result = { files: 2, writeups: 1, bytes: 1_200_000 }) {
  const post = vi.fn();
  const read = vi.fn();
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path === "/api/v1/storage") {
      read();
      return Response.json(storage);
    }
    if (path === "/api/v1/storage/media-removal") {
      post(init?.method, JSON.parse(String(init?.body)));
      return Response.json(result);
    }
    if (path === "/api/v1/themes") return Response.json({ themes: [], folderError: false });
    return Response.json({}, { status: 503 });
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const history = createMemoryHistory({ initialEntries: [initial] });
  render(<App queryClient={client} history={history} />);
  return { read, post };
}

test("Settings opens Storage with disk use, review links and an unlinked binned title", async () => {
  setup("/settings");
  fireEvent.click(await screen.findByRole("link", { name: "Open storage" }));
  const disk = within(await screen.findByRole("region", { name: "Disk use on this server" }));
  expect(within(screen.getByRole("main")).getByRole("link", { name: "Settings" }).getAttribute("href")).toBe(
    "/settings",
  );
  expect(disk.getByText("2.1 GB")).toBeTruthy();
  for (const [label, size] of [
    ["Recordings", "2 GB"],
    ["Images", "4 MB"],
    ["Other review files", "900 B"],
    ["Database", "120 MB"],
    ["Update backups", "32 KB"],
  ] as const)
    expect(disk.getByText(label).nextElementSibling?.textContent).toBe(size);
  const reviews = within(screen.getByRole("region", { name: "Largest reviews" }));
  expect(reviews.getByRole("link", { name: "Synthetic walkthrough" }).getAttribute("href")).toBe(`/r/${id}`);
  expect(reviews.getByText("1.2 GB")).toBeTruthy();
  expect(reviews.getByText("Older review").closest("a")).toBeNull();
  expect(reviews.getByText("In the bin")).toBeTruthy();
});

test("removal confirms the kind and age, reports files and bytes, and refreshes final disk use", async () => {
  const { read, post } = setup();
  const button = await screen.findByRole("button", { name: "Remove…" });
  fireEvent.click(button);
  const first = await screen.findByRole("alertdialog", { name: "Remove recordings from writeups older than 1 month?" });
  fireEvent.click(within(first).getByRole("button", { name: "Cancel" }));
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio", { name: "All media" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Writeup age" }), { target: { value: "90" } });
  fireEvent.click(button);
  const dialog = await screen.findByRole("alertdialog", {
    name: "Remove images and recordings from writeups older than 3 months?",
  });
  expect(dialog.textContent).toContain("This cannot be undone.");
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  expect(await screen.findByText("Removed 2 files and freed 1.2 MB.")).toBeTruthy();
  expect(post).toHaveBeenCalledExactlyOnceWith("POST", { kind: "media", olderThanDays: 90 });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
});

test.each([
  { files: 1, writeups: 1, bytes: 0 },
  { files: 0, writeups: 0, bytes: 32_000 },
])("removal evicts inactive revisions without a media event ($files files, $bytes bytes)", async (result) => {
  setup(undefined, result);
  const button = await screen.findByRole("button", { name: "Remove…" });
  const key = ["revision", id, 1];
  client.setQueryData(key, { removedMedia: [] });
  fireEvent.click(button);
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(client.getQueryState(key)).toBeUndefined());
});

test.each([
  ["Recordings only", "30", 32_000, "Freed 32 KB."],
  ["Recordings only", "30", 0, "No files matched. Try a shorter age or All media."],
  ["Recordings only", "7", 0, "No files matched. Try All media."],
  ["All media", "30", 0, "No files matched. Try a shorter age."],
  ["All media", "7", 0, "No files matched."],
] as const)("no new files with %s and %s days, %i bytes freed shows %s", async (kind, age, bytes, message) => {
  setup(undefined, { files: 0, writeups: 0, bytes });
  fireEvent.click(await screen.findByRole("radio", { name: kind }));
  fireEvent.change(screen.getByRole("combobox", { name: "Writeup age" }), { target: { value: age } });
  fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  expect(await screen.findByText(message)).toBeTruthy();
});
