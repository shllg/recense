import {
  ITEM_KINDS,
  type ItemView,
  type ItemViewList,
  type ItemViewPreferenceChange,
  isRunnableDefinition,
  type TagView,
} from "@recense/contract";
import { type UseQueryResult, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { Ellipsis } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { itemsQuery } from "../api/items.ts";
import { isMissingView, useChangeViewPreference } from "../api/mutations.ts";
import { inboxQuery } from "../api/queries.ts";
import { nameChoices, repositoryChoices, stateChoices } from "../lib/item-filters.ts";
import { allItems, editViewLink } from "../lib/item-query-url.ts";
import { Button } from "./ui/Button.tsx";
import { IconButton } from "./ui/IconButton.tsx";
import { Menu, type MenuItem } from "./ui/Menu.tsx";
import type { MenuOrigin } from "./ui/menu-origin.ts";
import { useToast } from "./ui/Toast.tsx";
import { DeleteViewDialog, RenameViewDialog } from "./views/EditViewDialogs.tsx";
import { SaveViewDialog } from "./views/SaveViewDialog.tsx";

type Panel = { action: "duplicate" | "rename" | "delete"; view: ItemView; origin?: MenuOrigin };
function ViewRow({
  view,
  index,
  length,
  pending,
  change,
  open,
}: {
  view: ItemView;
  index: number;
  length: number;
  pending: boolean;
  change: (key: string, preference: ItemViewPreferenceChange) => void;
  open: (panel: Panel, opener: HTMLButtonElement | null) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const label = `Actions for view “${view.name}”`;
  const items: MenuItem[] = [
    { label: "Move up", disabled: pending || index === 0, onSelect: () => change(view.key, { move: "up" }) },
    {
      label: "Move down",
      disabled: pending || index === length - 1,
      onSelect: () => change(view.key, { move: "down" }),
    },
    {
      label: view.hidden ? "Show view" : "Hide view",
      disabled: pending,
      onSelect: () => change(view.key, { hidden: !view.hidden }),
    },
  ];
  const dialog = (label: string, action: Panel["action"]): MenuItem => ({
    label,
    opensDialog: true,
    danger: action === "delete",
    onSelect: (origin) => open({ view, origin, action }, trigger.current),
  });
  if (isRunnableDefinition(view.definition)) {
    items.push(dialog("Duplicate view…", "duplicate"));
    if (!view.builtIn)
      items.push({
        label: "Edit filters…",
        asChild: true,
        children: <Link {...editViewLink(view.key)}>Edit filters…</Link>,
      });
  }
  if (!view.builtIn) items.push(dialog("Rename view…", "rename"), dialog("Delete view…", "delete"));
  return (
    <li className="flex items-center gap-2 py-1 text-14">
      <bdi dir="auto" className="min-w-0 flex-1 truncate" title={view.name}>
        {view.name}
      </bdi>
      {view.hidden && <span className="text-fg-3">Hidden</span>}
      <Menu
        label={label}
        triggerRef={trigger}
        trigger={<IconButton label={label} icon={Ellipsis} tooltip={false} />}
        items={items}
      />
    </li>
  );
}

export function ViewSettings({
  list,
  tags,
  sectionsAboveSettled,
}: {
  list: UseQueryResult<ItemViewList>;
  tags: TagView[] | undefined;
  sectionsAboveSettled: boolean;
}) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const preferences = useChangeViewPreference();
  const toast = useToast();
  const views = list.isPlaceholderData ? undefined : list.data?.views;
  const inbox = useQuery({ ...inboxQuery(), enabled: panel?.action === "duplicate" });
  const candidates = useInfiniteQuery({
    ...itemsQuery({ ...allItems, limit: 1 }),
    enabled: panel?.action === "duplicate" && !panel.view.builtIn,
  }).data?.pages[0];
  const hash = useLocation({ select: (location) => location.hash });
  useEffect(() => {
    if (hash === "views" && sectionsAboveSettled) heading.current?.scrollIntoView();
  }, [hash, sectionsAboveSettled]);
  const gone = panel && views && !views.some(({ key }) => key === panel.view.key);
  useEffect(() => {
    if (gone) {
      returnFocus.current = heading.current;
      setPanel(null);
    }
  }, [gone]);
  function change(key: string, preference: ItemViewPreferenceChange) {
    preferences.mutate(
      { key, ...preference },
      {
        onError: (error) => {
          if (!isMissingView(error)) toast.show({ tone: "danger", title: "Could not change views." });
        },
      },
    );
  }
  function open(panel: Panel, opener: HTMLButtonElement | null) {
    returnFocus.current = opener;
    setPanel(panel);
  }
  const close = () => setPanel(null);
  return (
    <section aria-labelledby="views" className="mt-10">
      <h2 id="views" ref={heading} tabIndex={-1} className="mb-4 text-16 font-semibold">
        Views
      </h2>
      {(list.isPlaceholderData || list.isPending) && <p role="status">Loading views…</p>}
      {views === undefined && list.isError && (
        <>
          <p role="alert">Could not load views.</p>
          <Button onClick={() => void list.refetch()}>Retry</Button>
        </>
      )}
      <ul className="m-0 list-none divide-y divide-line-1 p-0">
        {views?.map((view, index) => (
          <ViewRow
            key={view.key}
            view={view}
            index={index}
            length={views.length}
            pending={preferences.isPending}
            change={change}
            open={open}
          />
        ))}
      </ul>
      {panel?.action === "duplicate" && isRunnableDefinition(panel.view.definition) && (
        <SaveViewDialog
          title="Duplicate view"
          initialName={`${panel.view.name} copy`}
          definition={panel.view.definition}
          choices={{
            kind: ITEM_KINDS.map(({ key, label }) => ({ id: key, name: label })),
            tag: tags,
            group: inbox.data?.groups ?? [],
            machine: inbox.data?.items.map(({ origin }) => origin) ?? [],
            ...nameChoices("project", candidates?.projects, panel.view.definition.where),
            state: stateChoices,
            ...nameChoices("branch", candidates?.branches, panel.view.definition.where),
            ...repositoryChoices(candidates?.repositories, panel.view.definition.where),
          }}
          origin={panel.origin}
          returnFocus={returnFocus}
          onClose={close}
          onSaved={close}
        />
      )}
      {panel?.action === "rename" && (
        <RenameViewDialog view={panel.view} origin={panel.origin} returnFocus={returnFocus} onClose={close} />
      )}
      {panel?.action === "delete" && (
        <DeleteViewDialog
          view={panel.view}
          origin={panel.origin}
          returnFocus={returnFocus}
          onClose={close}
          onDeleted={() => {
            returnFocus.current = heading.current;
            close();
          }}
        />
      )}
    </section>
  );
}
