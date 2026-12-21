import {
  type BinView,
  BUILT_IN_VIEWS,
  type DoneItem,
  type DoneView,
  type HoursSetting,
  type ItemView,
  type ItemViewPreferenceChange,
  KeysSetting,
  type LimitSetting,
  type SettingsView,
  SHORTCUT_DEFAULTS,
  type TagView,
  type ThemeList,
} from "@recense/contract";
import { type InfiniteData, QueryClient } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App.tsx";
import { layoutKey } from "./lib/layout-store.ts";
import {
  createThemeStore,
  customThemeKey,
  selectCustomTheme,
  setThemePick,
  themeKey,
  useDownloadTheme,
  useThemeState,
} from "./lib/theme.ts";
import { themeSkillPrompt } from "./lib/theme-skill.ts";
import { Events } from "./test/events.ts";
import { customTheme } from "./test/themes.ts";

let doneResponse: (params: URLSearchParams) => DoneView | Promise<Response>;
let themeResponse: ThemeList | Promise<Response>;
let tags: TagView[];
let views: ItemView[];
let viewsResponse: Promise<Response> | undefined;
let tagsResponse: Promise<Response> | undefined;
let itemsResponse: Promise<Response> | undefined;
const emptyItems = {
  items: [],
  total: 0,
  nextCursor: null,
  nextChangeAt: null,
  serverTime: "2026-11-04T10:00:00.000Z",
  machines: [],
  projects: [],
};
const evening: ItemView = {
  ...BUILT_IN_VIEWS[0],
  key: "77777777-7777-4777-8777-000000000030",
  name: "Evening",
  builtIn: false,
  revision: 1,
};
let tagGate: Promise<void> | null = null;

beforeEach(() => {
  vi.stubGlobal("localStorage", new Storage());
  setThemePick("system");
  themeResponse = { themes: [], folderError: false };
  tags = [];
  views = [...BUILT_IN_VIEWS];
  viewsResponse = undefined;
  tagsResponse = undefined;
  itemsResponse = undefined;
  doneResponse = () => ({ items: [], total: 0, more: false, machines: [], projects: [] });
});

const clients: QueryClient[] = [];
test("Settings marks only agent-created tags and displays their names as text", async () => {
  const name = "<em>evening</em>";
  tags = [
    { id: crypto.randomUUID(), name, createdBy: "agent", items: 2 },
    { id: crypto.randomUUID(), name: "later", createdBy: "reviewer", items: 1 },
  ];
  setup();
  const section = within(await screen.findByRole("region", { name: "Tags" }));
  const link = await section.findByRole("link", { name: `Show items tagged ${name}` });
  expect(link.textContent).toBe(name);
  expect(link.querySelector("em")).toBeNull();
  expect(section.getByText("2 items").closest("li")).toBe(link.closest("li"));
  expect(section.getByText("Created by agent").closest("li")).toBe(link.closest("li"));
  expect(section.getByRole("link", { name: "Show items tagged later" })).toBeTruthy();
});
test("Settings renames a tag and confirms how many items lose it before deleting", async () => {
  tags = [{ id: crypto.randomUUID(), name: "evening", createdBy: "reviewer" as const, items: 4 }];
  setup();
  const section = within(await screen.findByRole("region", { name: "Tags" }));
  async function choose(name: string, action: string) {
    fireEvent.keyDown(await section.findByRole("button", { name: `Actions for tag “${name}”` }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: action }));
  }
  expect(await section.findByText("4 items")).toBeTruthy();
  await choose("evening", "Rename tag…");
  fireEvent.change(await screen.findByRole("textbox", { name: "Tag name" }), { target: { value: "night" } });
  fireEvent.click(screen.getByRole("button", { name: "Rename tag" }));
  await choose("night", "Delete tag…");
  const dialog = within(await screen.findByRole("alertdialog", { name: 'Delete tag "night"?' }));
  expect(dialog.getByText("4 items lose this tag.")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Cancel" })));
  fireEvent.click(dialog.getByRole("button", { name: "Delete tag" }));
  await section.findByText("No tags yet. Add one with Edit tags… in a review's or pub's menu.");
});
test("Settings closes a delete dialog whose tag another device deleted and focuses the Tags heading", async () => {
  const keep = { id: crypto.randomUUID(), name: "keep", createdBy: "reviewer" as const, items: 1 };
  const gone = { id: crypto.randomUUID(), name: "gone", createdBy: "reviewer" as const, items: 2 };
  tags = [keep, gone];
  const f = setup();
  const section = within(await screen.findByRole("region", { name: "Tags" }));
  fireEvent.keyDown(await section.findByRole("button", { name: "Actions for tag “gone”" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete tag…" }));
  await screen.findByRole("alertdialog", { name: 'Delete tag "gone"?' });
  tags = [keep];
  await act(async () => {
    await f.client.invalidateQueries({ queryKey: ["tags"] });
  });
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(section.getByRole("heading", { name: "Tags" })));
});
test.each(["Delete tag…", "Rename tag…"])(
  "Settings closes the %s dialog when its request answers 404",
  async (menuItem) => {
    const keep = { id: crypto.randomUUID(), name: "keep", createdBy: "reviewer" as const, items: 1 };
    const gone = { id: crypto.randomUUID(), name: "gone", createdBy: "reviewer" as const, items: 2 };
    tags = [keep, gone];
    let release = () => {};
    tagGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const f = setup();
      const section = within(await screen.findByRole("region", { name: "Tags" }));
      fireEvent.keyDown(await section.findByRole("button", { name: "Actions for tag “gone”" }), { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("menuitem", { name: menuItem }));
      const dialog = within(await screen.findByRole("alertdialog"));
      fireEvent.click(
        dialog.getByRole("button", { name: menuItem.startsWith("Delete") ? "Delete tag" : "Rename tag" }),
      );
      await waitFor(() =>
        expect(
          f.fetcher.mock.calls.some(
            ([, init]) => init?.method === (menuItem.startsWith("Delete") ? "DELETE" : "PATCH"),
          ),
        ).toBe(true),
      );
      expect(screen.queryByRole("alertdialog")).not.toBeNull();
      await act(async () => {
        release();
      });
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(section.getByRole("heading", { name: "Tags" })));
    } finally {
      tagGate = null;
    }
  },
);
test.each(["Delete tag…", "Rename tag…"])(
  "Settings keeps the %s dialog open while its request is held after the list dropped the tag",
  async (menuItem) => {
    const keep = { id: crypto.randomUUID(), name: "keep", createdBy: "reviewer" as const, items: 1 };
    const gone = { id: crypto.randomUUID(), name: "gone", createdBy: "reviewer" as const, items: 2 };
    tags = [keep, gone];
    let release = () => {};
    tagGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const f = setup();
      const section = within(await screen.findByRole("region", { name: "Tags" }));
      fireEvent.keyDown(await section.findByRole("button", { name: "Actions for tag “gone”" }), { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("menuitem", { name: menuItem }));
      const dialog = within(await screen.findByRole("alertdialog"));
      const method = menuItem.startsWith("Delete") ? "DELETE" : "PATCH";
      fireEvent.click(
        dialog.getByRole("button", { name: menuItem.startsWith("Delete") ? "Delete tag" : "Rename tag" }),
      );
      await waitFor(() => expect(f.fetcher.mock.calls.some(([, init]) => init?.method === method)).toBe(true));
      tags = [keep];
      await act(async () => {
        await f.client.invalidateQueries({ queryKey: ["tags"] });
      });
      await waitFor(() => expect(section.queryByText("gone")).toBeNull());
      expect(screen.queryByRole("alertdialog")).not.toBeNull();
      await act(async () => {
        release();
      });
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(section.getByRole("heading", { name: "Tags" })));
    } finally {
      tagGate = null;
    }
  },
);
const binVersion = "a".repeat(64);
const defaultKeys = KeysSetting.parse({
  commands: Object.fromEntries(
    Object.entries(SHORTCUT_DEFAULTS).map(([command, key]) => [
      command,
      { value: key, default: key, source: "default", fileError: false, clashWith: null },
    ]),
  ),
  fileError: false,
});
const defaultSetting: HoursSetting = {
  value: 12,
  source: "default",
  default: 12,
  file: null,
  override: null,
  fileError: false,
};
const defaultDays = { ...defaultSetting, value: 14, default: 14 };
const defaultLimit: LimitSetting = { ...defaultSetting, value: 5, default: 5 };
function setup(
  setting: Partial<HoursSetting> = {},
  path = "/settings",
  patchResponse?: Promise<Response>,
  binned: BinView = { items: [], total: 0, more: false, version: binVersion },
  pageSize = 200,
  limit: Partial<LimitSetting> = {},
  settingsResponse?: Promise<Response>,
) {
  let bin = binned;
  let view: SettingsView = {
    approvedActiveHours: { ...defaultSetting, ...setting },
    approvedActiveLimit: { ...defaultLimit, ...limit },
    doneDays: defaultDays,
    keys: defaultKeys,
    serverTime: "2026-11-04T10:00:00.000Z",
  };
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/v1/items/query") return itemsResponse ?? Response.json(emptyItems);
    if (path === "/api/v1/views" && init?.method !== "POST")
      return viewsResponse ? (await viewsResponse).clone() : Response.json({ views });
    if (path === "/api/v1/views" && init?.method === "POST") {
      const created = { ...evening, ...JSON.parse(String(init.body)), key: crypto.randomUUID() };
      views = [...views, created];
      return Response.json(created, { status: 201 });
    }
    if (path.startsWith("/api/v1/view-preferences/") && init?.method === "PATCH") {
      const { move, hidden }: ItemViewPreferenceChange = JSON.parse(String(init.body));
      const index = views.findIndex(({ key }) => path.endsWith(`/${key}`));
      const view = views[index];
      if (!view) throw new Error("Missing test view");
      views = [...views];
      views.splice(index, 1);
      const next = index + (move === "up" ? -1 : move === "down" ? 1 : 0);
      views.splice(next, 0, { ...view, hidden: hidden ?? view.hidden });
      return Response.json({ views });
    }
    if (path === `/api/v1/views/${evening.key}` && init?.method === "DELETE") {
      views = views.filter((view) => view.key !== evening.key);
      return new Response(null, { status: 204 });
    }
    if (path === `/api/v1/views/${evening.key}` && init?.method === "PATCH") {
      return Response.json(
        { error: { code: "invalid_state", message: "A view with this name exists." } },
        { status: 409 },
      );
    }
    if (path === "/api/v1/tags") return tagsResponse ? (await tagsResponse).clone() : Response.json({ tags });
    const tag = tags.find((tag) => path === `/api/v1/tags/${tag.id}`);
    if (tag && tagGate && (init?.method === "PATCH" || init?.method === "DELETE")) {
      await tagGate;
      return Response.json({ error: { code: "not_found", message: "No such tag." } }, { status: 404 });
    }
    if (tag && init?.method === "PATCH") {
      tag.name = JSON.parse(String(init.body)).name;
      return Response.json(tag);
    }
    if (tag && init?.method === "DELETE") {
      tags = tags.filter((t) => t.id !== tag.id);
      return new Response(null, { status: 204 });
    }
    if (path === "/api/v1/themes")
      return themeResponse instanceof Promise ? themeResponse : Response.json(themeResponse);
    if (path === "/api/v1/done" || path.startsWith("/api/v1/done?")) {
      const result = doneResponse(new URL(path, "http://localhost").searchParams);
      return result instanceof Promise ? result : Response.json(result);
    }
    if (path === "/api/v1/bin" || path.startsWith("/api/v1/bin?")) {
      if (init?.method === "DELETE") {
        bin = { items: [], total: 0, more: false, version: binVersion };
        return new Response(null, { status: 204 });
      }
      const query = new URL(path, "http://localhost").searchParams;
      const beforeId = query.get("beforeId");
      const beforeAt = query.get("beforeAt");
      const items = bin.items.filter(
        (item) =>
          !beforeId || !beforeAt || item.binnedAt < beforeAt || (item.binnedAt === beforeAt && item.id > beforeId),
      );
      return Response.json({
        ...bin,
        items: items.slice(0, pageSize),
        more: bin.more || pageSize < items.length,
      });
    }
    if ((path.startsWith("/api/v1/bin/") && init?.method === "DELETE") || path.endsWith("/restore")) {
      const reviewId = path.split("/")[4];
      bin = { ...bin, items: bin.items.filter((item) => item.id !== reviewId), total: bin.total - 1 };
      return new Response(null, { status: 204 });
    }
    if (path === "/api/v1/settings") {
      if (init?.method !== "PATCH" && settingsResponse) return settingsResponse;
      if (init?.method === "PATCH") {
        if (patchResponse) return patchResponse;
        const update = JSON.parse(String(init.body)) as {
          approvedActiveHours?: number | null;
          approvedActiveLimit?: number | null;
          doneDays?: number | null;
        };
        for (const key of ["approvedActiveHours", "approvedActiveLimit", "doneDays"] as const) {
          const override = update[key];
          if (override === undefined) continue;
          const old = view[key];
          view = {
            ...view,
            [key]: {
              ...old,
              override,
              value: override ?? old.file ?? old.default,
              source: override !== null ? "override" : old.file !== null ? "file" : "default",
            },
          };
        }
      }
      return Response.json(view);
    }
    return Response.json({
      items: [],
      approvedActiveHours: 12,
      approvedActiveLimit: 5,
      serverTime: "2026-11-04T10:00:00.000Z",
    });
  });
  vi.stubGlobal("fetch", fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(client);
  const invalidate = vi.spyOn(client, "invalidateQueries");
  render(
    <StrictMode>
      <App queryClient={client} history={createMemoryHistory({ initialEntries: [path] })} />
    </StrictMode>,
  );
  return {
    client,
    invalidate,
    fetcher,
    setBin: (view: BinView) => {
      bin = view;
    },
    patches: () => fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH"),
  };
}
afterEach(() => {
  cleanup();
  setThemePick("system");
  delete document.documentElement.dataset.theme;
  for (const client of clients.splice(0)) client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const hoursForm = () =>
  within(
    screen.getByRole("spinbutton", { name: "Keep approved reviews in Active for" }).closest("form") as HTMLFormElement,
  );
const field = () => screen.findByRole<HTMLInputElement>("spinbutton", { name: "Keep approved reviews in Active for" });
const save = () => hoursForm().getByRole<HTMLButtonElement>("button", { name: "Save" });

test("Appearance shows the theme skill prompt and copies its exact text", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.spyOn(navigator, "clipboard", "get").mockReturnValue({ writeText } as unknown as Clipboard);
  setup();
  const appearance = within(await screen.findByRole("region", { name: "Appearance" }));
  const prompt = appearance.getByText(/Make me a custom theme for recense/);
  expect(prompt.textContent).toBe(themeSkillPrompt(__RECENSE_VERSION__));
  expect(prompt.textContent).toContain(
    "https://raw.githubusercontent.com/shllg/recense/refs/heads/main/docs/skills/recense-theme/SKILL.md",
  );
  fireEvent.click(appearance.getByRole("button", { name: "Copy" }));
  expect(writeText).toHaveBeenCalledExactlyOnceWith(themeSkillPrompt(__RECENSE_VERSION__));
  expect(await appearance.findByRole("button", { name: "Copied" })).toBeTruthy();
  expect(appearance.getByText("Text copied").closest('[role="status"]')).toBeTruthy();
});

test("a failed prompt copy selects the text and announces how to copy it", async () => {
  const writeText = vi.fn().mockRejectedValue(new Error("denied"));
  vi.spyOn(navigator, "clipboard", "get").mockReturnValue({ writeText } as unknown as Clipboard);
  setup();
  const appearance = within(await screen.findByRole("region", { name: "Appearance" }));
  fireEvent.click(appearance.getByRole("button", { name: "Copy" }));
  expect((await appearance.findByText("Select and copy the text")).closest('[role="status"]')).toBeTruthy();
  expect(window.getSelection()?.toString()).toBe(themeSkillPrompt(__RECENSE_VERSION__));
});

test("Appearance is first, defaults to System and applies every choice immediately", async () => {
  const f = setup();
  const group = within(await screen.findByRole("radiogroup", { name: "Appearance" }));
  expect(group.getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["System", "Dark", "Light"]);
  expect(group.getByRole("radio", { name: "System" }).getAttribute("aria-checked")).toBe("true");
  const appearance = within(screen.getByRole("region", { name: "Appearance" }));
  expect(appearance.getByText("Applies to this device only.")).toBeTruthy();
  expect(screen.getAllByRole("heading", { level: 2 })[0]?.textContent).toBe("Appearance");
  for (const label of ["Dark", "Light", "System"]) {
    fireEvent.click(group.getByRole("radio", { name: label }));
    expect(document.documentElement.dataset.theme).toBe(label === "System" ? undefined : label.toLowerCase());
    expect(group.getByRole("radio", { name: label }).getAttribute("aria-checked")).toBe("true");
  }
  expect(f.patches()).toHaveLength(0);
});

test("PDF previews default to Full and save each choice only on this device", async () => {
  const f = setup();
  const section = within(await screen.findByRole("region", { name: "PDF previews" }));
  const group = within(section.getByRole("radiogroup", { name: "PDF previews" }));
  expect(section.getByText("Applies to this device only.")).toBeTruthy();
  expect(group.getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["Full", "Lighter", "Off"]);
  expect(group.getByRole("radio", { checked: true }).textContent).toBe("Full");
  for (const [label, mode] of Object.entries({ Lighter: "light", Off: "off", Full: "full" })) {
    fireEvent.click(group.getByRole("radio", { name: label }));
    expect(group.getByRole("radio", { checked: true }).textContent).toBe(label);
    expect(JSON.parse(localStorage.getItem(layoutKey) ?? "{}").pdfPreviews).toBe(mode);
  }
  expect(f.patches()).toHaveLength(0);
});

test("Appearance works while server settings load and after they fail", async () => {
  let respond: (response: Response) => void = () => {};
  const pending = new Promise<Response>((resolve) => {
    respond = resolve;
  });
  setup({}, "/settings", undefined, undefined, undefined, undefined, pending);
  await screen.findByText("Loading settings…");
  fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
  expect(document.documentElement.dataset.theme).toBe("dark");
  await act(async () => respond(new Response(null, { status: 500 })));
  await screen.findByText("Could not load settings. Try again.");
  fireEvent.click(screen.getByRole("radio", { name: "Light" }));
  expect(document.documentElement.dataset.theme).toBe("light");
});

test.each([
  { source: "default", value: 12, input: "", note: "Default." },
  { source: "file", value: 24, input: "24", note: "From the config file.", file: 24 },
  { source: "override", value: 2, input: "2", note: "Set here.", override: 2, file: 24 },
] as const)("renders $source state and disables unchanged Save", async (state) => {
  setup(state);
  const input = await field();
  expect(input.value).toBe(state.input);
  expect(input.placeholder).toBe("12 hours");
  expect(input.min).toBe("0");
  expect(input.max).toBe("720");
  expect(input.step).toBe("1");
  expect(input.inputMode).toBe("numeric");
  expect(screen.getByRole("heading", { name: "Inbox", level: 2 })).toBeTruthy();
  expect(hoursForm().getByText(state.note)).toBeTruthy();
  expect(save().disabled).toBe(true);
  expect(!!screen.queryByRole("button", { name: "Reset" })).toBe(state.source === "override");
  if (state.source === "override") expect(screen.getByText("The config file says 24 hours.")).toBeTruthy();
});
test("shows the file error and singular hour", async () => {
  setup({ source: "override", value: 1, override: 1, file: 1, fileError: true });
  await field();
  expect(screen.getByText("The config file says 1 hour.")).toBeTruthy();
  expect(screen.getByText("hour")).toBeTruthy();
  expect(screen.getByText("The config file's value can't be used, so it is ignored.")).toBeTruthy();
});
test.each([false, true])("Save sends a number and refreshes settings and review caches (submit=%s)", async (submit) => {
  const f = setup();
  const input = await field();
  fireEvent.change(input, { target: { value: "24" } });
  if (submit) fireEvent.submit(input.closest("form") as HTMLFormElement);
  else fireEvent.click(save());
  await hoursForm().findByText("Set here.");
  expect(f.patches()).toHaveLength(1);
  expect(JSON.parse(String(f.patches()[0]?.[1]?.body))).toEqual({ approvedActiveHours: 24 });
  expect(f.client.getQueryData<SettingsView>(["settings"])?.approvedActiveHours.value).toBe(24);
  expect(f.invalidate).toHaveBeenCalledWith({ queryKey: ["inbox"] });
  expect(f.invalidate).toHaveBeenCalledWith({ queryKey: ["review"] });
  expect(save().disabled).toBe(true);
});
test.each(["Save", "Reset"])("%s can clear an override and fall back to the file", async (button) => {
  const f = setup({ source: "override", value: 2, override: 2, file: 24 });
  const input = await field();
  if (button === "Save") fireEvent.change(input, { target: { value: "" } });
  fireEvent.click(hoursForm().getByRole("button", { name: button }));
  await hoursForm().findByText("From the config file.");
  expect(input.value).toBe("24");
  expect(JSON.parse(String(f.patches()[0]?.[1]?.body))).toEqual({ approvedActiveHours: null });
});
test("the file value can be pinned as an override", async () => {
  const f = setup({ source: "file", value: 24, file: 24 });
  const input = await field();
  expect(save().disabled).toBe(true);
  fireEvent.change(input, { target: { value: "" } });
  fireEvent.change(input, { target: { value: "24" } });
  expect(save().disabled).toBe(false);
  fireEvent.click(save());
  await hoursForm().findByText("Set here.");
  expect(f.patches()).toHaveLength(1);
  expect(String(f.patches()[0]?.[1]?.body)).toBe('{"approvedActiveHours":24}');
});
test("clearing a file value leaves Save disabled", async () => {
  setup({ source: "file", value: 24, file: 24 });
  fireEvent.change(await field(), { target: { value: "" } });
  expect(save().disabled).toBe(true);
});
test("Reset without a file falls back to an empty default input", async () => {
  setup({ source: "override", value: 2, override: 2 });
  const input = await field();
  fireEvent.click(screen.getByRole("button", { name: "Reset" }));
  await hoursForm().findByText("Default.");
  expect(input.value).toBe("");
});
test.each(["-1", "721", "1.5", "1e2"])("invalid input %s reports whole hours without sending", async (value) => {
  const f = setup();
  const input = await field();
  fireEvent.change(input, { target: { value } });
  fireEvent.click(save());
  expect(await screen.findByText("Enter whole hours from 0 to 720.")).toBeTruthy();
  expect(f.patches()).toHaveLength(0);
});
test("Save stays disabled while pending and failures remain visible", async () => {
  const pending = Promise.withResolvers<Response>();
  const f = setup({}, "/settings", pending.promise);
  fireEvent.change(await field(), { target: { value: "2" } });
  fireEvent.click(save());
  await waitFor(() => expect(save().disabled).toBe(true));
  expect(f.patches()).toHaveLength(1);
  await act(async () =>
    pending.resolve(Response.json({ error: { code: "internal", message: "Failed" } }, { status: 500 })),
  );
  await screen.findByText("Could not save settings. Try again.");
  expect(save().disabled).toBe(false);
});
test("inbox header links to Settings", async () => {
  setup({}, "/");
  const link = await screen.findByRole("link", { name: "Settings" });
  expect(link.getAttribute("href")).toBe("/settings");
  fireEvent.click(link);
  await screen.findByRole("heading", { name: "Settings", level: 1 });
  await field();
});

test("a delayed background GET cannot overwrite the saved settings view", async () => {
  const f = setup();
  const input = await field();
  const delayed = Promise.withResolvers<Response>();
  f.fetcher.mockImplementationOnce(async () => delayed.promise);
  let refresh: Promise<void> | undefined;
  act(() => {
    refresh = f.client.invalidateQueries({ queryKey: ["settings"] });
  });
  await waitFor(() => expect(f.client.isFetching({ queryKey: ["settings"] })).toBe(1));
  fireEvent.change(input, { target: { value: "0" } });
  fireEvent.click(save());
  await hoursForm().findByText("Set here.");
  await act(async () => {
    delayed.resolve(
      Response.json({
        approvedActiveHours: defaultSetting,
        approvedActiveLimit: defaultLimit,
        doneDays: defaultDays,
        keys: defaultKeys,
        serverTime: "2026-11-04T10:00:00.000Z",
      }),
    );
    await refresh;
  });
  expect(input.value).toBe("0");
  expect(f.client.getQueryData<SettingsView>(["settings"])?.approvedActiveHours).toMatchObject({
    value: 0,
    source: "override",
  });
});

const capLabel = "Show at most this many approved reviews in Active";
const capField = () => screen.findByRole<HTMLInputElement>("spinbutton", { name: capLabel });
const capForm = () => within(screen.getByRole("spinbutton", { name: capLabel }).closest("form") as HTMLFormElement);
const setupCap = (limit: Partial<LimitSetting> = {}) => setup({}, "/settings", undefined, undefined, undefined, limit);

test.each([
  { source: "default", value: 5, input: "", note: "Default." },
  { source: "file", value: 10, input: "10", note: "From the config file.", file: 10 },
  { source: "override", value: 2, input: "2", note: "Set here.", override: 2, file: 10 },
] as const)("the approval cap renders its $source state", async (state) => {
  setupCap(state);
  const input = await capField();
  expect(input.value).toBe(state.input);
  expect(input.placeholder).toBe("5 reviews");
  expect(input.min).toBe("0");
  expect(input.max).toBe("200");
  expect(input.step).toBe("1");
  expect(input.inputMode).toBe("numeric");
  expect(capForm().getByText(state.note)).toBeTruthy();
  expect(capForm().getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
  expect(!!capForm().queryByRole("button", { name: "Reset" })).toBe(state.source === "override");
  if (state.source === "override") expect(capForm().getByText("The config file says 10 reviews.")).toBeTruthy();
});

test("the cap shows its own file error and singular review", async () => {
  setupCap({ source: "override", value: 1, override: 1, file: 1, fileError: true });
  await capField();
  expect(capForm().getByText("The config file says 1 review.")).toBeTruthy();
  expect(capForm().getByText("review")).toBeTruthy();
  expect(capForm().getByText("The config file's value can't be used, so it is ignored.")).toBeTruthy();
  expect(hoursForm().queryByText("The config file's value can't be used, so it is ignored.")).toBeNull();
});

test.each([0, 10, 200])("saving cap %s patches only the cap and refreshes review caches", async (value) => {
  const f = setupCap();
  fireEvent.change(await capField(), { target: { value: String(value) } });
  fireEvent.click(capForm().getByRole("button", { name: "Save" }));
  await capForm().findByText("Set here.");
  expect(f.patches()).toHaveLength(1);
  expect(JSON.parse(String(f.patches()[0]?.[1]?.body))).toEqual({ approvedActiveLimit: value });
  expect(f.client.getQueryData<SettingsView>(["settings"])?.approvedActiveLimit.value).toBe(value);
  expect(f.client.getQueryData<SettingsView>(["settings"])?.approvedActiveHours.value).toBe(12);
  expect(f.invalidate).toHaveBeenCalledWith({ queryKey: ["inbox"] });
  expect(f.invalidate).toHaveBeenCalledWith({ queryKey: ["review"] });
});

test.each(["Save", "Reset"])("%s clears the cap override and falls back to the file", async (button) => {
  const f = setupCap({ source: "override", value: 2, override: 2, file: 10 });
  const input = await capField();
  if (button === "Save") fireEvent.change(input, { target: { value: "" } });
  fireEvent.click(capForm().getByRole("button", { name: button }));
  await capForm().findByText("From the config file.");
  expect(input.value).toBe("10");
  expect(JSON.parse(String(f.patches()[0]?.[1]?.body))).toEqual({ approvedActiveLimit: null });
});

test("Reset without a file returns the cap to an empty default field", async () => {
  setupCap({ source: "override", value: 2, override: 2 });
  const input = await capField();
  fireEvent.click(capForm().getByRole("button", { name: "Reset" }));
  await capForm().findByText("Default.");
  expect(input.value).toBe("");
  expect(input.placeholder).toBe("5 reviews");
});

test.each(["-1", "201", "1.5", "1e2"])("invalid cap input %s is rejected without sending", async (value) => {
  const f = setupCap();
  fireEvent.change(await capField(), { target: { value } });
  fireEvent.click(capForm().getByRole("button", { name: "Save" }));
  expect(await capForm().findByText("Enter a whole number from 0 to 200.")).toBeTruthy();
  expect(f.patches()).toHaveLength(0);
});

test("Done days validate, save and refresh the inbox", async () => {
  const f = setup();
  const field = await screen.findByRole<HTMLInputElement>("spinbutton", { name: "Keep done items in the inbox for" });
  const form = within(field.closest("form") as HTMLFormElement);
  expect(field.placeholder).toBe("14 days");
  fireEvent.change(field, { target: { value: "366" } });
  fireEvent.click(form.getByRole("button", { name: "Save" }));
  expect(form.getByText("Enter whole days from 0 to 365.")).toBeTruthy();
  expect(f.patches()).toHaveLength(0);
  fireEvent.change(field, { target: { value: "0" } });
  fireEvent.click(form.getByRole("button", { name: "Save" }));
  await form.findByText("Set here.");
  expect(JSON.parse(String(f.patches()[0]?.[1]?.body))).toEqual({ doneDays: 0 });
  expect(f.invalidate).toHaveBeenCalledWith({ queryKey: ["inbox"] });
});

test("Settings Done lists links in page order, sends its cursor and starts each filter on the first page", async () => {
  const machines = [
    { id: "11111111-1111-4111-8111-111111111111", name: "Archive" },
    { id: "22222222-2222-4222-8222-222222222222", name: "Workshop" },
  ] as const;
  const projects = ["Atlas"];
  const first: DoneItem = {
    tags: [],
    id: "33333333-3333-4333-8333-333333333333",
    title: "Review <notes>",
    kind: "review",
    state: "approved",
    origin: machines[1],
    project: null,
    branch: null,
    updatedAt: "2026-11-04T10:00:00.000Z",
    newestRevision: 3,
  };
  const last: DoneItem = {
    ...first,
    id: "44444444-4444-4444-8444-444444444444",
    title: "Older pub",
    kind: "publish",
    state: "settled",
    origin: machines[0],
    project: "Atlas",
    updatedAt: "2026-10-04T10:00:00.000Z",
    newestRevision: 1,
  };
  const requests: Record<string, string>[] = [];
  doneResponse = (params) => {
    requests.push(Object.fromEntries(params));
    if (params.get("beforeId") === first.id)
      return { items: [last], total: 2, more: false, machines: [...machines], projects };
    if (params.size) return { items: [], total: 0, more: false, machines: [...machines], projects };
    return { items: [first], total: 2, more: true, machines: [...machines], projects };
  };
  setup();
  const done = within(await screen.findByRole("region", { name: "Done" }));
  const firstLink = await done.findByRole("link", { name: /Review <notes>/ });
  expect(firstLink.getAttribute("href")).toBe(`/r/${first.id}?rev=3`);
  expect(firstLink.textContent).toContain("Workshop · Approved");
  expect(done.getByText(first.title).dir).toBe("auto");
  expect(done.getByText("Showing 1 of 2.")).toBeTruthy();
  fireEvent.click(done.getByRole("button", { name: "Show older" }));
  const lastLink = await done.findByRole("link", { name: /Older pub/ });
  expect(lastLink.getAttribute("href")).toBe(`/r/${last.id}?rev=1`);
  expect(lastLink.textContent).toContain("Archive · Atlas · Retired");
  expect(done.getAllByRole("link")).toEqual([firstLink, lastLink]);
  expect(requests.at(-1)).toEqual({ beforeId: first.id, beforeAt: first.updatedAt });
  expect(done.queryByRole("button", { name: "Show older" })).toBeNull();

  fireEvent.click(done.getByRole("radio", { name: "Pubs" }));
  await done.findByText("No done item matches.");
  expect(requests.at(-1)).toEqual({ kind: "publish" });
  fireEvent.change(done.getByRole("combobox", { name: "Machine" }), { target: { value: machines[0].id } });
  fireEvent.change(done.getByRole("combobox", { name: "Project" }), { target: { value: "Atlas" } });
  const search = done.getByRole("searchbox", { name: "Search done items" });
  fireEvent.change(search, { target: { value: "old" } });
  fireEvent.change(search, { target: { value: "older" } });
  await waitFor(() =>
    expect(requests.at(-1)).toEqual({ kind: "publish", machine: machines[0].id, project: "Atlas", q: "older" }),
  );
  expect(requests.some((params) => params.q === "old")).toBe(false);
  fireEvent.click(await done.findByRole("button", { name: "Clear filters" }));
  expect(await done.findByRole("link", { name: /Review <notes>/ })).toBeTruthy();
});

test("Settings Done keeps its selects and Clear filters when a filtered request fails, and retries", async () => {
  const machines = [
    { id: "11111111-1111-4111-8111-111111111111", name: "Archive" },
    { id: "22222222-2222-4222-8222-222222222222", name: "Workshop" },
  ];
  let fail = true;
  doneResponse = (params) => {
    if (params.size === 0) return { items: [], total: 0, more: false, machines, projects: ["Atlas"] };
    if (fail) return Promise.resolve(new Response("boom", { status: 500 }));
    return { items: [], total: 0, more: false, machines, projects: ["Atlas"] };
  };
  setup();
  const done = within(await screen.findByRole("region", { name: "Done" }));
  await done.findByText("No done items.");
  fireEvent.change(done.getByRole("combobox", { name: "Machine" }), { target: { value: machines[0]?.id } });
  const alert = await done.findByRole("alert");
  expect(alert.textContent).toContain("Could not load done items.");
  expect(done.getByRole("combobox", { name: "Machine" })).toBeTruthy();
  expect(done.getByRole("combobox", { name: "Project" })).toBeTruthy();
  expect(done.getByRole("button", { name: "Clear filters" })).toBeTruthy();
  fail = false;
  fireEvent.click(done.getByRole("button", { name: "Try again" }));
  await done.findByText("No done item matches.");
  expect(done.queryByRole("alert")).toBeNull();
});

test("Settings Done shows one Clear filters while a refetch fails for a cached no-match list", async () => {
  let fail = false;
  doneResponse = (params) => {
    if (params.size > 0 && fail) return Promise.resolve(new Response("boom", { status: 500 }));
    return { items: [], total: 0, more: false, machines: [], projects: [] };
  };
  setup();
  const done = within(await screen.findByRole("region", { name: "Done" }));
  await done.findByText("No done items.");
  fireEvent.click(done.getByRole("radio", { name: "Pubs" }));
  await done.findByText("No done item matches.");
  fail = true;
  fireEvent.click(done.getByRole("radio", { name: "Reviews" }));
  fireEvent.click(done.getByRole("radio", { name: "Pubs" }));
  await done.findByRole("alert");
  expect(done.queryByText("No done item matches.")).toBeNull();
  expect(done.getAllByRole("button", { name: "Clear filters" })).toHaveLength(1);
  expect(done.getByRole("button", { name: "Try again" })).toBeTruthy();
  fail = false;
  fireEvent.click(done.getByRole("button", { name: "Try again" }));
  await done.findByText("No done item matches.");
  expect(done.queryByRole("alert")).toBeNull();
  expect(done.getAllByRole("button", { name: "Clear filters" })).toHaveLength(1);
});

test("Settings Done handles an empty list and hides unused filters", async () => {
  setup();
  const section = await screen.findByRole("region", { name: "Done" });
  expect(section.id).toBe("done");
  const done = within(section);
  await done.findByText("No done items.");
  expect(done.queryByRole("combobox")).toBeNull();
  expect(done.queryByRole("button", { name: "Show older" })).toBeNull();
});

test.each(["themes", "settings"])(
  "Settings #done waits for the %s data before it scrolls, then scrolls once",
  async (late) => {
    const pending = Promise.withResolvers<void>();
    const originalUrl = window.location.href;
    const originalState = window.history.state;
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    try {
      window.history.replaceState(null, "", "/settings#done");
      if (late === "themes") {
        themeResponse = pending.promise.then(() => Response.json({ themes: [], folderError: false }));
        setup();
      } else {
        const view = {
          approvedActiveHours: defaultSetting,
          approvedActiveLimit: defaultLimit,
          doneDays: defaultDays,
          keys: defaultKeys,
          serverTime: "2026-11-04T10:00:00.000Z",
        };
        setup(
          {},
          "/settings",
          undefined,
          undefined,
          200,
          {},
          pending.promise.then(() => Response.json(view)),
        );
      }
      const section = await screen.findByRole("region", { name: "Done" });
      await within(section).findByText("No done items.");
      expect(scroll.mock.contexts.includes(section)).toBe(false);
      await act(async () => pending.resolve());
      await waitFor(() => expect(scroll.mock.contexts.filter((element) => element === section)).toHaveLength(1));
    } finally {
      window.history.replaceState(originalState, "", originalUrl);
    }
  },
);

test.each(["#done", "#done-later"])("Settings scrolls to the loaded Done section only for #done (%s)", async (hash) => {
  const pending = Promise.withResolvers<void>();
  const page: DoneView = { items: [], total: 0, more: false, machines: [], projects: [] };
  doneResponse = () => pending.promise.then(() => Response.json(page));
  const originalUrl = window.location.href;
  const originalState = window.history.state;
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  try {
    window.history.replaceState(null, "", `/settings${hash}`);
    setup();
    const section = await screen.findByRole("region", { name: "Done" });
    await within(section).findByText("Loading done items…");
    expect(scroll.mock.contexts).not.toContain(section);
    const lookup = vi.spyOn(document, "getElementById");
    await act(async () => pending.resolve());
    await within(section).findByText("No done items.");
    expect(scroll.mock.contexts.filter((element) => element === section)).toHaveLength(hash === "#done" ? 1 : 0);
    expect(lookup).not.toHaveBeenCalledWith("done");
  } finally {
    window.history.replaceState(originalState, "", originalUrl);
  }
});

test("Done search flags nine words without sending them and accepts the corrected eight", async () => {
  const { fetcher } = setup();
  await screen.findByText("No done items.");
  const field = screen.getByRole("searchbox", { name: "Search done items" });
  const eight = "one two three four five six seven eight";
  const searched = () => fetcher.mock.calls.map(([path]) => path).filter((path) => path.startsWith("/api/v1/done?"));
  vi.useFakeTimers();
  try {
    fireEvent.change(field, { target: { value: `${eight} nine` } });
    expect(screen.getByText("Use at most 8 words.")).toBeTruthy();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(searched()).toEqual([]);
    fireEvent.change(field, { target: { value: eight } });
    expect(screen.queryByText("Use at most 8 words.")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(searched()).toEqual([`/api/v1/done?${new URLSearchParams({ q: eight })}`]);
  } finally {
    vi.useRealTimers();
  }
});

test("Settings Done reports a pending or failed request", async () => {
  const pending = Promise.withResolvers<Response>();
  doneResponse = () => pending.promise;
  setup();
  const done = within(await screen.findByRole("region", { name: "Done" }));
  expect(await done.findByText("Loading done items…")).toBeTruthy();
  await act(async () => pending.resolve(new Response(null, { status: 500 })));
  expect((await done.findByRole("alert")).textContent).toBe("Could not load done items. Try again");
});

const binId = "33333333-3333-4333-8333-333333333333";
const binItem = {
  id: binId,
  title: "Binned review",
  machine: "Workshop",
  binnedAt: "2026-11-04T09:00:00.000Z",
};
const calls = (f: ReturnType<typeof setup>, method: string, path: string) =>
  f.fetcher.mock.calls.filter(([called, init]) => called === path && init?.method === method);

test("the bin lists title, machine and deleted time, and Empty bin is disabled when empty", async () => {
  setup();
  await screen.findByText("The bin is empty.");
  expect(screen.getByRole("heading", { name: "Bin" })).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Empty bin" }).disabled).toBe(true);
});
test("the bin shows each item and says when it is cut short", async () => {
  setup({}, "/settings", undefined, { items: [binItem], total: 3, more: true, version: binVersion });
  const link = await screen.findByRole("link", { name: "Binned review" });
  expect(link.getAttribute("href")).toBe(`/r/${binId}`);
  expect(screen.getByText(/Workshop · Deleted /)).toBeTruthy();
  expect(screen.getByText("Showing 1 of 3.")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Empty bin" }).disabled).toBe(false);
});
test("Restore needs no confirm, calls restore and toasts", async () => {
  const f = setup({}, "/settings", undefined, { items: [binItem], total: 1, more: false, version: binVersion });
  fireEvent.click(await screen.findByRole("button", { name: "Restore" }));
  await screen.findByText("Restored “Binned review”");
  expect(calls(f, "POST", `/api/v1/reviews/${binId}/restore`)).toHaveLength(1);
  await screen.findByText("The bin is empty.");
  expect(f.invalidate).toHaveBeenCalledWith({ queryKey: ["inbox"] });
  expect(f.invalidate).toHaveBeenCalledWith({ queryKey: ["bin"] });
});
test("Delete for good asks first, and Cancel calls nothing", async () => {
  const f = setup({}, "/settings", undefined, { items: [binItem], total: 1, more: false, version: binVersion });
  fireEvent.click(await screen.findByRole("button", { name: "Delete for good" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Delete “Binned review” for good?" });
  expect(
    within(dialog).getByText("This removes the review, its revisions, comments and Sends. This cannot be undone."),
  ).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(f.fetcher.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
});
test("Delete for good calls DELETE on the bin item and toasts", async () => {
  const f = setup({}, "/settings", undefined, { items: [binItem], total: 1, more: false, version: binVersion });
  fireEvent.click(await screen.findByRole("button", { name: "Delete for good" }));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete for good" }));
  await screen.findByText("Deleted “Binned review”");
  expect(calls(f, "DELETE", `/api/v1/bin/${binId}`)).toHaveLength(1);
  await screen.findByText("The bin is empty.");
});
test("Empty bin asks with the count, and Cancel calls nothing", async () => {
  const f = setup({}, "/settings", undefined, { items: [binItem], total: 1, more: false, version: binVersion });
  await screen.findByText("Binned review");
  fireEvent.click(screen.getByRole("button", { name: "Empty bin" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Empty the bin?" });
  expect(
    within(dialog).getByText(
      "This deletes the 1 review in the bin for good, with their revisions, comments and Sends. This cannot be undone.",
    ),
  ).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(calls(f, "DELETE", "/api/v1/bin")).toHaveLength(0);
});
test("Empty bin calls DELETE on the bin and toasts", async () => {
  const f = setup({}, "/settings", undefined, { items: [binItem], total: 1, more: false, version: binVersion });
  await screen.findByText("Binned review");
  fireEvent.click(screen.getByRole("button", { name: "Empty bin" }));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Empty bin" }));
  await screen.findByText("Emptied the bin");
  expect(calls(f, "DELETE", "/api/v1/bin")).toHaveLength(1);
  expect(JSON.parse(String(calls(f, "DELETE", "/api/v1/bin")[0]?.[1]?.body))).toEqual({ version: binVersion });
});

test.each(["Restore", "Delete for good"])("Show older appends a page and %s works on it", async (action) => {
  const older = {
    ...binItem,
    id: "44444444-4444-4444-8444-444444444444",
    title: "Older review",
    binnedAt: "2026-11-03T09:00:00.000Z",
  };
  const f = setup(
    {},
    "/settings",
    undefined,
    { items: [binItem, older], total: 2, more: false, version: binVersion },
    1,
  );
  await screen.findByText("Showing 1 of 2.");
  expect(screen.queryByText(older.title)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show older" }));
  const row = (await screen.findByText(older.title)).closest("li");
  expect(screen.getByText(binItem.title)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
  expect(
    f.fetcher.mock.calls.some(
      ([path]) => path === `/api/v1/bin?${new URLSearchParams({ beforeAt: binItem.binnedAt, beforeId: binId })}`,
    ),
  ).toBe(true);
  if (!row) throw new Error("Missing older item");
  fireEvent.click(within(row).getByRole("button", { name: action }));
  if (action === "Delete for good") {
    const dialog = await screen.findByRole("alertdialog", { name: "Delete “Older review” for good?" });
    fireEvent.click(within(dialog).getByRole("button", { name: action }));
  }
  await screen.findByText(`${action === "Restore" ? "Restored" : "Deleted"} “Older review”`);
  expect(
    calls(
      f,
      action === "Restore" ? "POST" : "DELETE",
      action === "Restore" ? `/api/v1/reviews/${older.id}/restore` : `/api/v1/bin/${older.id}`,
    ),
  ).toHaveLength(1);
  await waitFor(() => expect(screen.queryByText(older.title)).toBeNull());
  expect(screen.getByText(binItem.title)).toBeTruthy();
});

test("Show older works after the cursor row was deleted and Empty bin uses the first page's version and count", async () => {
  const older = { ...binItem, id: "44444444-4444-4444-8444-444444444444", title: "Older review" };
  const f = setup(
    {},
    "/settings",
    undefined,
    { items: [binItem, older], total: 2, more: false, version: binVersion },
    1,
  );
  await screen.findByText("Showing 1 of 2.");
  f.setBin({ items: [older], total: 1, more: false, version: "b".repeat(64) });
  fireEvent.click(screen.getByRole("button", { name: "Show older" }));
  await screen.findByText(older.title);
  const pages = f.client.getQueryData<InfiniteData<BinView>>(["bin"])?.pages;
  expect(pages?.[1]?.version).not.toBe(pages?.[0]?.version);
  expect(pages?.[1]?.total).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Empty bin" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(within(dialog).getByText(/This deletes the 2 reviews in the bin/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Empty bin" }));
  await screen.findByText("Emptied the bin");
  expect(JSON.parse(String(calls(f, "DELETE", "/api/v1/bin")[0]?.[1]?.body))).toEqual({ version: binVersion });
});

test("Empty bin stays enabled when the listing has a count but no items", async () => {
  const f = setup({}, "/settings", undefined, { items: [], total: 1, more: false, version: binVersion });
  await screen.findByText("The bin is empty.");
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Empty bin" });
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Empty bin" }));
  await screen.findByText("Emptied the bin");
  expect(JSON.parse(String(calls(f, "DELETE", "/api/v1/bin")[0]?.[1]?.body))).toEqual({ version: binVersion });
});

test("Empty bin closes its dialog, refreshes the bin and toasts the server's message on a version conflict", async () => {
  const f = setup({}, "/settings", undefined, { items: [binItem], total: 1, more: false, version: binVersion });
  await screen.findByText(binItem.title);
  fireEvent.click(screen.getByRole("button", { name: "Empty bin" }));
  const dialog = await screen.findByRole("alertdialog");
  f.setBin({ items: [], total: 0, more: false, version: "b".repeat(64) });
  f.fetcher.mockImplementationOnce(async () =>
    Response.json(
      { error: { code: "invalid_state", message: "The bin changed. Check it and try again." } },
      { status: 409 },
    ),
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Empty bin" }));
  await screen.findByText("The bin changed. Check it and try again.");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await screen.findByText("The bin is empty.");
  expect(screen.queryByText(binItem.title)).toBeNull();
  expect(f.invalidate).toHaveBeenCalledWith({ queryKey: ["bin"] });
  expect(calls(f, "DELETE", "/api/v1/bin")).toHaveLength(1);
  expect(JSON.parse(String(calls(f, "DELETE", "/api/v1/bin")[0]?.[1]?.body))).toEqual({ version: binVersion });
});

test("Empty bin preserves the shown version and count while its confirmation is open", async () => {
  const f = setup({}, "/settings", undefined, { items: [binItem], total: 1, more: false, version: binVersion });
  await screen.findByText(binItem.title);
  fireEvent.click(screen.getByRole("button", { name: "Empty bin" }));
  const dialog = await screen.findByRole("alertdialog");
  act(() =>
    f.client.setQueryData<InfiniteData<BinView>>(["bin"], {
      pages: [
        {
          items: [
            {
              ...binItem,
              id: "44444444-4444-4444-8444-444444444444",
              binnedAt: "2026-11-05T09:00:00.000Z",
              title: "Just binned",
            },
            binItem,
          ],
          total: 2,
          more: false,
          version: "b".repeat(64),
        },
      ],
      pageParams: [undefined],
    }),
  );
  await screen.findByText("Just binned");
  expect(within(dialog).getByText(/This deletes the 1 review in the bin/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Empty bin" }));
  await screen.findByText("Emptied the bin");
  expect(JSON.parse(String(calls(f, "DELETE", "/api/v1/bin")[0]?.[1]?.body))).toEqual({ version: binVersion });
});

test("Appearance lists valid themes with their base and refused themes as text", async () => {
  themeResponse = {
    themes: [
      customTheme,
      { valid: false, name: "faint", base: "light", problems: ["fg-1 on bg-app: 2.10 to 1, needs 4.5 to 1."] },
    ],
    folderError: false,
  };
  const { patches } = setup();
  const pick = await screen.findByRole("radio", { name: /^mine/ });
  expect(screen.getByText("Dark base")).toBeTruthy();
  expect(screen.getByText("faint")).toBeTruthy();
  expect(screen.queryByRole("radio", { name: /faint/ })).toBeNull();
  expect(screen.getByText("fg-1 on bg-app: 2.10 to 1, needs 4.5 to 1.")).toBeTruthy();
  fireEvent.click(pick);
  expect(localStorage.getItem(themeKey)).toBe("theme:mine");
  expect(JSON.parse(localStorage.getItem(customThemeKey) ?? "null")).toEqual(customTheme);
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect((pick as HTMLInputElement).checked).toBe(true);
  expect(patches()).toHaveLength(0);
});

test("a theme event replaces Settings' pending first list with the refused theme and its reason", async () => {
  const first = Promise.withResolvers<Response>();
  themeResponse = first.promise;
  const { client, fetcher, invalidate } = setup();
  await screen.findByText("Loading themes…");
  await waitFor(() => expect(Events.opened.some((source) => source.readyState !== Events.CLOSED)).toBe(true));
  expect(client.getQueryData(["themes"])).toBeUndefined();
  const themeCalls = () => fetcher.mock.calls.filter(([path]) => path === "/api/v1/themes");
  const initialReads = themeCalls().length;
  const reason = "syn-comment on bg-hover: 1.03 to 1, needs 3 to 1.";
  themeResponse = {
    themes: [{ valid: false, name: "mine", base: "light", problems: [reason] }],
    folderError: false,
  };
  act(() => Events.opened.at(-1)?.emit("themes", {}));
  // Keep the first response pending through the refresh batch: invalidation alone is swallowed.
  await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["themes"] }));
  await act(async () => first.resolve(Response.json({ themes: [customTheme], folderError: false })));
  await screen.findByText(reason);
  expect(themeCalls()).toHaveLength(initialReads + 1);
  expect(client.getQueryData(["themes"])).toEqual(themeResponse);
  expect(screen.getByText("mine")).toBeTruthy();
  expect(screen.queryByRole("radio", { name: /^mine/ })).toBeNull();
});

test("theme events apply valid edits without reloading; refused and missing updates keep the last valid version", async () => {
  themeResponse = { themes: [customTheme], folderError: false };
  selectCustomTheme(customTheme);
  const { fetcher, invalidate } = setup();
  await screen.findByRole("radio", { name: /^mine/ });
  await waitFor(() => expect(Events.opened.some((source) => source.readyState !== Events.CLOSED)).toBe(true));
  const changed = { ...customTheme, scales: { "n-950": "#223344" }, themeColor: "#223344" };
  themeResponse = { themes: [changed], folderError: false };
  act(() => Events.opened.at(-1)?.emit("themes", {}));
  await waitFor(() => expect(document.documentElement.style.getPropertyValue("--n-950")).toBe("#223344"));
  await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["themes"] }));
  expect(fetcher.mock.calls.filter(([path]) => path === "/api/v1/themes").length).toBeGreaterThanOrEqual(2);
  const reason = "fg-1 on bg-app: 2.10 to 1, needs 4.5 to 1.";
  themeResponse = { themes: [{ valid: false, name: "mine", base: "dark", problems: [reason] }], folderError: false };
  act(() => Events.opened.at(-1)?.emit("themes", {}));
  const note = await screen.findByText(
    (_, element) =>
      element?.getAttribute("role") === "status" &&
      element.textContent.includes("This device keeps its last valid version of mine."),
  );
  expect(note.textContent).toContain("This device keeps its last valid version of mine.");
  expect(note.textContent).toContain(reason);
  expect(document.documentElement.style.getPropertyValue("--n-950")).toBe("#223344");
  expect(JSON.parse(localStorage.getItem(customThemeKey) ?? "null")).toEqual(changed);
  themeResponse = { themes: [], folderError: false };
  doneResponse = () => ({ items: [], total: 0, more: false, machines: [], projects: [] });
  act(() => Events.opened.at(-1)?.emit("themes", {}));
  await screen.findByText(/The theme is no longer available on this server/);
  expect(document.documentElement.style.getPropertyValue("--n-950")).toBe("#223344");
});

test("Appearance shows the empty hint, folder error, loading and retry states", async () => {
  const pending = Promise.withResolvers<Response>();
  themeResponse = pending.promise;
  const { client } = setup();
  expect(await screen.findByText("Loading themes…")).toBeTruthy();
  const expectPrompt = () => {
    expect(screen.getByText(/Make me a custom theme for recense/).textContent).toBe(
      themeSkillPrompt(__RECENSE_VERSION__),
    );
    expect(
      within(screen.getByRole("region", { name: "Appearance" })).getByRole("button", { name: "Copy" }),
    ).toBeTruthy();
  };
  expectPrompt();
  await act(async () =>
    pending.resolve(Response.json({ error: { code: "internal_error", message: "Unavailable" } }, { status: 500 })),
  );
  expect(await screen.findByText("Could not load themes.", { exact: false })).toBeTruthy();
  expectPrompt();
  themeResponse = { themes: [], folderError: false };
  doneResponse = () => ({ items: [], total: 0, more: false, machines: [], projects: [] });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("recense theme copy dark mine")).toBeTruthy();
  expectPrompt();
  themeResponse = { themes: [], folderError: true };
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["themes"] });
  });
  expect(await screen.findByText("The themes folder could not be read.")).toBeTruthy();
  expectPrompt();
  expect(screen.queryByText("recense theme copy dark mine")).toBeNull();
});

function DownloadTheme() {
  const { checked } = useThemeState();
  return (
    <output aria-label="Download theme" data-checked={checked?.valid}>
      {useDownloadTheme()}
    </output>
  );
}

test.each(["resume", "select"])(
  "a tab without a held version seeds another tab's saved theme on %s after refusal",
  async (action) => {
    const entry = { ...customTheme, name: `seed-${action}` };
    themeResponse = { themes: [entry], folderError: false };
    const { client } = setup();
    const pick = await screen.findByRole("radio", { name: new RegExp(`^${entry.name}`) });
    expect(client.getQueryData(["themes"])).toEqual({ themes: [entry], folderError: false });
    expect(localStorage.getItem(themeKey)).toBeNull();
    const newer = { ...entry, scales: { "n-950": "#223344" }, themeColor: "#223344" };
    const tabB = createThemeStore();
    tabB.selectCustomTheme(newer);
    const writes = vi.spyOn(localStorage, "setItem");
    const applied = vi.spyOn(document.documentElement.style, "setProperty");
    themeResponse = {
      themes: [{ valid: false, name: entry.name, base: "dark", problems: ["theme.json is not valid JSON."] }],
      folderError: false,
    };
    // Tab A resumes with its old query cache before the invalid response arrives.
    if (action === "select") fireEvent.click(pick);
    else act(() => window.dispatchEvent(new StorageEvent("storage", { key: themeKey, storageArea: localStorage })));
    expect(localStorage.getItem(themeKey)).toBe(`theme:${entry.name}`);
    expect(JSON.parse(localStorage.getItem(customThemeKey) ?? "null")).toEqual(newer);
    render(<DownloadTheme />);
    await waitFor(() => expect(screen.getByLabelText("Download theme").getAttribute("data-checked")).toBe("false"));
    expect(screen.getByLabelText("Download theme").textContent).toBe("dark");
    expect(client.getQueryData(["themes"])).toEqual({ themes: [entry], folderError: false });
    expect(applied).not.toHaveBeenCalledWith("--n-950", "#112233");
    expect(writes.mock.calls.filter(([key]) => key === customThemeKey)).toEqual([]);
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["themes"] });
    });
    const note = await screen.findByText(
      (_, element) =>
        element?.getAttribute("role") === "status" &&
        element.textContent.includes(`This device keeps its last valid version of ${entry.name}.`),
    );
    expect(note.textContent).toContain(`This device keeps its last valid version of ${entry.name}.`);
    expect(document.documentElement.style.getPropertyValue("--n-950")).toBe("#223344");
    expect(JSON.parse(localStorage.getItem(customThemeKey) ?? "null")).toEqual(newer);
  },
);

test("refused theme names and reasons render only as text", async () => {
  themeResponse = {
    themes: [
      { valid: false, name: "<img src=x onerror=alert(1)>", base: null, problems: ["<script>alert(1)</script>"] },
    ],
    folderError: false,
  };
  setup();
  expect(await screen.findByText("<img src=x onerror=alert(1)>")).toBeTruthy();
  expect(screen.getByText("<script>alert(1)</script>")).toBeTruthy();
  expect(document.querySelector("main img, main script")).toBeNull();
});

async function openViewMenu(name: string) {
  const trigger = await screen.findByRole("button", { name: `Actions for view “${name}”` });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  return within(await screen.findByRole("menu"));
}
async function viewAction(name: string, action: string) {
  fireEvent.click((await openViewMenu(name)).getByRole("menuitem", { name: action }));
}

test.each([
  ["All", ["Move up", "Move down", "Hide view", "Duplicate view…"]],
  [
    "Evening",
    ["Move up", "Move down", "Hide view", "Duplicate view…", "Edit filters…", "Rename view…", "Delete view…"],
  ],
  ["Future", ["Move up", "Move down", "Show view", "Rename view…", "Delete view…"]],
] as const)("Settings offers the supported row actions for %s", async (name, labels) => {
  views.push(evening, {
    ...evening,
    key: crypto.randomUUID(),
    name: "Future",
    hidden: true,
    definition: { version: 3 },
  });
  setup();
  const menu = await openViewMenu(name);
  expect(menu.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(labels);
  if (name === "Evening")
    expect(menu.getByRole("menuitem", { name: "Edit filters…" }).getAttribute("href")).toBe(
      `/items?items=${evening.key}`,
    );
  if (name === "All") expect(menu.getByRole("menuitem", { name: "Move up" }).hasAttribute("data-disabled")).toBe(true);
  if (name === "Future")
    expect(menu.getByRole("menuitem", { name: "Move down" }).hasAttribute("data-disabled")).toBe(true);
});

test("Settings moves and hides a view by sending only the selected change", async () => {
  views = [BUILT_IN_VIEWS[0], BUILT_IN_VIEWS[1], evening, { ...BUILT_IN_VIEWS[2], hidden: true }];
  const { fetcher } = setup();
  const region = within(await screen.findByRole("region", { name: "Views" }));
  await viewAction("Evening", "Move up");
  const patches = () =>
    fetcher.mock.calls
      .filter(([path, init]) => path === `/api/v1/view-preferences/${evening.key}` && init?.method === "PATCH")
      .map(([, init]) => JSON.parse(String(init?.body)));
  await waitFor(() =>
    expect(region.getAllByRole("listitem").map((row) => row.querySelector("bdi")?.textContent)).toEqual([
      "All",
      "Evening",
      "Reviews",
      "Pubs",
    ]),
  );
  expect(patches()).toEqual([{ move: "up" }]);
  await viewAction("Evening", "Hide view");
  await waitFor(() => expect(region.getAllByText("Hidden")).toHaveLength(2));
  expect(patches().at(-1)).toEqual({ hidden: true });
});

test("a failed preference change keeps the server order and shows a danger toast", async () => {
  views.push(evening);
  const { fetcher } = setup();
  const menu = await openViewMenu("Evening");
  fetcher.mockResolvedValueOnce(Response.error());
  fireEvent.click(menu.getByRole("menuitem", { name: "Move up" }));
  await screen.findByText("Could not change views.");
  const region = within(screen.getByRole("region", { name: "Views" }));
  expect(region.getAllByRole("listitem").at(-1)?.textContent).toContain("Evening");
});

test("renaming a saved view keeps the taken name for correction", async () => {
  views.push(evening);
  setup();
  await viewAction("Evening", "Rename view…");
  const input = await screen.findByRole<HTMLInputElement>("textbox", { name: "View name" });
  expect(input.value).toBe("Evening");
  fireEvent.change(input, { target: { value: "All" } });
  fireEvent.click(screen.getByRole("button", { name: "Rename view" }));
  await screen.findByText("A view with this name exists.");
  expect(input.value).toBe("All");
});

test("deleting the selected view focuses Cancel and switches this browser to All after confirmation", async () => {
  views.push(evening);
  localStorage.setItem("recense:inbox-view", evening.key);
  setup();
  await viewAction("Evening", "Delete view…");
  const dialog = within(await screen.findByRole("alertdialog", { name: 'Delete "Evening"?' }));
  expect(dialog.getByText("Your items and tags stay in the inbox.")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Cancel" })));
  expect(localStorage.getItem("recense:inbox-view")).toBe(evening.key);
  fireEvent.click(dialog.getByRole("button", { name: "Delete view" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.queryByRole("button", { name: "Actions for view “Evening”" })).toBeNull();
  expect(localStorage.getItem("recense:inbox-view")).toBe("all");
});

test("duplicating Reviews retains the stored waiting rule and leaves the inbox pick alone", async () => {
  localStorage.setItem("recense:inbox-view", "pubs");
  const { fetcher } = setup();
  await viewAction("Reviews", "Duplicate view…");
  const dialog = within(await screen.findByRole("alertdialog", { name: "Duplicate view" }));
  expect(dialog.getByRole("listitem").textContent).toBe("(Kind is Review or Agent waiting is yes)");
  expect(dialog.getByText("Recently updated · No limit")).toBeTruthy();
  expect(dialog.getByRole<HTMLInputElement>("textbox", { name: "View name" }).value).toBe("Reviews copy");
  fireEvent.click(dialog.getByRole("button", { name: "Save view" }));
  await screen.findByRole("button", { name: "Actions for view “Reviews copy”" });
  const call = fetcher.mock.calls.find(([path, init]) => path === "/api/v1/views" && init?.method === "POST");
  expect(JSON.parse(String(call?.[1]?.body))).toEqual({
    name: "Reviews copy",
    definition: BUILT_IN_VIEWS[1].definition,
  });
  expect(localStorage.getItem("recense:inbox-view")).toBe("pubs");
});

test.each(["A view with this name exists.", "You can save at most 50 views. Delete one first."])(
  "the save dialog preserves the name on %s",
  async (message) => {
    const { fetcher } = setup();
    await viewAction("All", "Duplicate view…");
    const dialog = within(await screen.findByRole("alertdialog", { name: "Duplicate view" }));
    expect(dialog.getByText("All items")).toBeTruthy();
    const field = dialog.getByRole<HTMLInputElement>("textbox", { name: "View name" });
    fireEvent.change(field, { target: { value: "Evening" } });
    fetcher.mockResolvedValueOnce(Response.json({ error: { code: "invalid_state", message } }, { status: 409 }));
    fireEvent.click(dialog.getByRole("button", { name: "Save view" }));
    await dialog.findByText(message);
    expect(field.value).toBe("Evening");
  },
);

test.each([
  [["Evening"], "This tag is used by 1 view. Evening will need new filters."],
  [["Evening", "Evening exports"], "This tag is used by 2 views. Evening and Evening exports will need new filters."],
  [["Morning", "Midday", "Evening"], "This tag is used by 3 views. Morning, Midday and Evening will need new filters."],
] as const)("tag deletion names the affected views %j", async (names, warning) => {
  const tag = { id: crypto.randomUUID(), name: "Dusk", items: 4, createdBy: "reviewer" as const };
  tags = [tag];
  for (const name of names) {
    views.push({
      ...evening,
      key: crypto.randomUUID(),
      name,
      definition: {
        ...BUILT_IN_VIEWS[0].definition,
        where: { not: { any: [{ field: "tag", op: "isNot", values: [tag.id] }] } },
      },
    });
  }
  setup();
  fireEvent.keyDown(await screen.findByRole("button", { name: "Actions for tag “Dusk”" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete tag…" }));
  const dialog = within(await screen.findByRole("alertdialog", { name: 'Delete tag "Dusk"?' }));
  expect(dialog.getByText("4 items lose this tag.")).toBeTruthy();
  expect(dialog.getByText(warning)).toBeTruthy();
});

test.each(["Rename view", "Delete view", "Hide view", "Move up"])(
  "Settings refreshes the list and closes the action when %s returns 404",
  async (action) => {
    views.push(evening);
    const { fetcher } = setup();
    const menu = await openViewMenu("Evening");
    const hasDialog = action === "Rename view" || action === "Delete view";
    if (hasDialog) {
      fireEvent.click(menu.getByRole("menuitem", { name: `${action}…` }));
      await screen.findByRole("alertdialog");
    }
    views = [...BUILT_IN_VIEWS];
    const reads = () => fetcher.mock.calls.filter(([path]) => path === "/api/v1/views").length;
    const before = reads();
    fetcher.mockResolvedValueOnce(
      Response.json({ error: { code: "not_found", message: "Missing view" } }, { status: 404 }),
    );
    fireEvent.click(
      hasDialog ? screen.getByRole("button", { name: action }) : menu.getByRole("menuitem", { name: action }),
    );
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Actions for view “Evening”" })).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByText("Could not change views.")).toBeNull();
    if (hasDialog)
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Views" })));
  },
);

test("Settings closes an open view dialog when a list refresh removes its view", async () => {
  views.push(evening);
  const { client } = setup();
  await viewAction("Evening", "Duplicate view…");
  await screen.findByRole("alertdialog");
  views = [...BUILT_IN_VIEWS];
  await act(() => client.invalidateQueries({ queryKey: ["views"] }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Views" })));
});

test.each(["success", "failure"])("tag deletion waits for the real views list and handles %s", async (result) => {
  const tag = { id: crypto.randomUUID(), name: "Dusk", items: 1, createdBy: "reviewer" as const };
  tags = [tag];
  views.push({
    ...evening,
    definition: { ...BUILT_IN_VIEWS[0].definition, where: { field: "tag", op: "is", values: [tag.id] } },
  });
  const held = Promise.withResolvers<Response>();
  viewsResponse = held.promise;
  setup();
  fireEvent.keyDown(await screen.findByRole("button", { name: "Actions for tag “Dusk”" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete tag…" }));
  const dialog = within(await screen.findByRole("alertdialog"));
  const remove = dialog.getByRole<HTMLButtonElement>("button", { name: "Delete tag" });
  expect(dialog.getByRole("status").textContent).toBe("Checking views…");
  expect(remove.disabled).toBe(true);
  held.resolve(result === "success" ? Response.json({ views }) : Response.error());
  await dialog.findByText(
    result === "success" ? /This tag is used by 1 view/ : "Could not check which views use this tag.",
  );
  expect(remove.disabled).toBe(false);
  fireEvent.click(remove);
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

test("Duplicate shows an unresolved tag while the tags list is pending or failed", async () => {
  const tag = { id: crypto.randomUUID(), name: "Dusk", items: 1, createdBy: "reviewer" as const };
  views.push({
    ...evening,
    definition: { ...BUILT_IN_VIEWS[0].definition, where: { field: "tag", op: "is", values: [tag.id] } },
  });
  const held = Promise.withResolvers<Response>();
  tagsResponse = held.promise;
  const { client } = setup();
  await viewAction("Evening", "Duplicate view…");
  const dialog = within(await screen.findByRole("alertdialog"));
  expect(dialog.getByRole("listitem").textContent).toBe("Tag is …");
  held.resolve(Response.error());
  await waitFor(() => expect(client.getQueryState(["tags"])?.status).toBe("error"));
  expect(dialog.getByRole("listitem").textContent).toBe("Tag is …");
  tagsResponse = Promise.resolve(Response.json({ tags: [tag] }));
  await act(() => client.invalidateQueries({ queryKey: ["tags"] }));
  await dialog.findByText("Dusk");
});

test("Duplicate shows a repository's key while loading and its name when the list arrives", async () => {
  const repository = { id: "abcdef1".padEnd(64, "0"), name: "Parcel" };
  views.push({
    ...evening,
    definition: {
      ...BUILT_IN_VIEWS[0].definition,
      version: 2,
      where: { field: "repository", op: "is", values: [repository.id] },
    },
  });
  const held = Promise.withResolvers<Response>();
  itemsResponse = held.promise;
  setup();
  await viewAction("Evening", "Duplicate view…");
  const dialog = within(await screen.findByRole("alertdialog", { name: "Duplicate view" }));
  expect(dialog.getByRole("listitem").textContent).toBe("Repository is …, key abcdef1");
  held.resolve(Response.json({ ...emptyItems, repositories: [repository] }));
  await waitFor(() => expect(dialog.getByRole("listitem").textContent).toBe("Repository is Parcel, key abcdef1"));
});

test("view names validate code points on input and allow 60 two-unit characters", async () => {
  const { fetcher } = setup();
  await viewAction("All", "Duplicate view…");
  const dialog = within(await screen.findByRole("alertdialog"));
  const field = dialog.getByRole<HTMLInputElement>("textbox", { name: "View name" });
  const save = dialog.getByRole("button", { name: "Save view" });
  expect(field.maxLength < 0 || field.maxLength >= 120).toBe(true);
  fireEvent.change(field, { target: { value: "  " } });
  expect(dialog.getByText("Enter a view name.")).toBeTruthy();
  fireEvent.change(field, { target: { value: "📦".repeat(61) } });
  expect(dialog.getByText("Use at most 60 characters.")).toBeTruthy();
  fireEvent.click(save);
  expect(fetcher.mock.calls.some(([path, init]) => path === "/api/v1/views" && init?.method === "POST")).toBe(false);
  const name = "📦".repeat(60);
  fireEvent.change(field, { target: { value: name } });
  expect(dialog.queryByText("Use at most 60 characters.")).toBeNull();
  fireEvent.click(save);
  await screen.findByRole("button", { name: `Actions for view “${name}”` });
});

test.each(["Move up", "Delete view…"])(
  "Settings keeps the result of %s when refreshing views fails",
  async (action) => {
    views.push(evening);
    const { client } = setup();
    const menu = await openViewMenu("Evening");
    viewsResponse = Promise.resolve(Response.error());
    fireEvent.click(menu.getByRole("menuitem", { name: action }));
    if (action === "Delete view…") fireEvent.click(await screen.findByRole("button", { name: "Delete view" }));
    await waitFor(() => expect(client.getQueryState(["views"])?.status).toBe("error"));
    expect(screen.queryByText("Could not load views.")).toBeNull();
    const region = within(screen.getByRole("region", { name: "Views" }));
    expect(region.getAllByRole("listitem").map((row) => row.querySelector("bdi")?.textContent)).toEqual(
      action === "Move up" ? ["All", "Reviews", "Evening", "Pubs"] : ["All", "Reviews", "Pubs"],
    );
    expect(client.getQueryData(["views"])).toEqual({ views });
  },
);

test("Settings keeps the affected view names and tag chips after failed refetches", async () => {
  const tag = { id: crypto.randomUUID(), name: "Dusk", items: 1, createdBy: "reviewer" as const };
  tags = [tag];
  views.push({
    ...evening,
    definition: { ...BUILT_IN_VIEWS[0].definition, where: { field: "tag", op: "is", values: [tag.id] } },
  });
  const { client } = setup();
  fireEvent.keyDown(await screen.findByRole("button", { name: "Actions for tag “Dusk”" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete tag…" }));
  const dialog = within(await screen.findByRole("alertdialog"));
  const warning = "This tag is used by 1 view. Evening will need new filters.";
  await dialog.findByText(warning);
  tagsResponse = viewsResponse = Promise.resolve(Response.error());
  await act(async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["tags"] }),
      client.invalidateQueries({ queryKey: ["views"] }),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(dialog.getByText(warning)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByText("Could not load tags.")).toBeNull();
  await viewAction("Evening", "Duplicate view…");
  const duplicate = within(await screen.findByRole("alertdialog"));
  expect(duplicate.getByRole("listitem").textContent).toBe("Tag is Dusk");
});
