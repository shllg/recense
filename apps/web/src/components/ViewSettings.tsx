import { ITEM_KINDS, type ItemView, type ItemViewList, isRunnableDefinition, type TagView } from "@recense/contract";
import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { Ellipsis } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useDeleteView, useSetViewPreferences, useUpdateView } from "../api/mutations.ts";
import { inboxQuery } from "../api/queries.ts";
import { useInboxViewStore } from "../lib/inbox-view.tsx";
import { editViewLink } from "../lib/item-query-url.ts";
import { Button } from "./ui/Button.tsx";
import { Dialog } from "./ui/Dialog.tsx";
import { IconButton } from "./ui/IconButton.tsx";
import { Menu, type MenuItem } from "./ui/Menu.tsx";
import type { MenuOrigin } from "./ui/menu-origin.ts";
import { useToast } from "./ui/Toast.tsx";
import { SaveViewDialog, ViewNameDialog } from "./views/SaveViewDialog.tsx";

type Panel = { action: "duplicate" | "rename" | "delete"; view: ItemView; origin?: MenuOrigin };
type Preference = "up" | "down" | "hide";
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
  change: (index: number, preference: Preference) => void;
  open: (panel: Panel, opener: HTMLButtonElement | null) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const label = `Actions for view “${view.name}”`;
  const items: MenuItem[] = [
    { label: "Move up", disabled: pending || index === 0, onSelect: () => change(index, "up") },
    { label: "Move down", disabled: pending || index === length - 1, onSelect: () => change(index, "down") },
    { label: view.hidden ? "Show view" : "Hide view", disabled: pending, onSelect: () => change(index, "hide") },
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
  tags: TagView[];
  sectionsAboveSettled: boolean;
}) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const deleting = useRef(false);
  const preferences = useSetViewPreferences();
  const rename = useUpdateView();
  const remove = useDeleteView();
  const store = useInboxViewStore();
  const toast = useToast();
  const views = list.isPlaceholderData ? [] : (list.data?.views ?? []);
  const inbox = useQuery({ ...inboxQuery(), enabled: panel?.action === "duplicate" });
  const hash = useLocation({ select: (location) => location.hash });
  useEffect(() => {
    if (hash === "views" && sectionsAboveSettled) heading.current?.scrollIntoView();
  }, [hash, sectionsAboveSettled]);
  function change(index: number, preference: Preference) {
    const view = views[index];
    if (!view || preferences.isPending) return;
    const order = views.map((view) => view.key);
    const hidden = new Set(views.filter((view) => view.hidden).map((view) => view.key));
    if (preference === "hide") {
      if (view.hidden) hidden.delete(view.key);
      else hidden.add(view.key);
    } else {
      const other = index + (preference === "up" ? -1 : 1);
      const neighbor = order[other];
      if (!neighbor) return;
      order[other] = view.key;
      order[index] = neighbor;
    }
    preferences.mutate(
      { order, hidden: [...hidden] },
      {
        onError: () => toast.show({ tone: "danger", title: "Could not change views." }),
      },
    );
  }
  function open(panel: Panel, opener: HTMLButtonElement | null) {
    returnFocus.current = opener;
    setDeleteError("");
    setPanel(panel);
  }
  const close = () => setPanel(null);
  async function deleteView(view: ItemView) {
    if (deleting.current) return;
    deleting.current = true;
    try {
      await remove.mutateAsync(view.key);
      store.syncStoredView();
      if (store.snapshot().viewKey === view.key) store.update({ viewKey: "all", filter: "" });
      returnFocus.current = heading.current;
      close();
    } catch {
      setDeleteError("Could not delete view.");
    } finally {
      deleting.current = false;
    }
  }
  return (
    <section aria-labelledby="views" className="mt-10">
      <h2 id="views" ref={heading} tabIndex={-1} className="mb-4 text-16 font-semibold">
        Views
      </h2>
      {(list.isPlaceholderData || list.isPending) && <p role="status">Loading views…</p>}
      {list.isError && (
        <>
          <p role="alert">Could not load views.</p>
          <Button onClick={() => void list.refetch()}>Retry</Button>
        </>
      )}
      <ul className="m-0 list-none divide-y divide-line-1 p-0">
        {views.map((view, index) => (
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
            project: [],
          }}
          origin={panel.origin}
          returnFocus={returnFocus}
          onClose={close}
          onSaved={close}
        />
      )}
      {panel?.action === "rename" && (
        <ViewNameDialog
          title="Rename view"
          action="Rename view"
          initialName={panel.view.name}
          failure="Could not rename view."
          origin={panel.origin}
          returnFocus={returnFocus}
          onClose={close}
          onSubmit={async (name) => {
            await rename.mutateAsync({ id: panel.view.key, name });
            close();
          }}
        />
      )}
      {panel?.action === "delete" && (
        <Dialog
          open
          origin={panel.origin}
          returnFocus={returnFocus}
          preferReturnFocus
          title={`Delete "${panel.view.name}"?`}
          titleClassName="wrap-anywhere"
          description="Your items and tags stay in the inbox."
          onOpenChange={(open) => {
            if (!open && !deleting.current) close();
          }}
          actions={
            <>
              <Button variant="ghost" data-autofocus disabled={remove.isPending} onClick={close}>
                Cancel
              </Button>
              <Button variant="danger" loading={remove.isPending} onClick={() => void deleteView(panel.view)}>
                Delete view
              </Button>
            </>
          }
        >
          {deleteError && <p role="alert">{deleteError}</p>}
        </Dialog>
      )}
    </section>
  );
}
