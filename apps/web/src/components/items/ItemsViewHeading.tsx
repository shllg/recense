import { type ItemQueryDefinition, type ItemView, isRunnableDefinition } from "@recense/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useBlocker, useNavigate, useRouter } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { useRef, useState } from "react";
import { ApiError } from "../../api/client.ts";
import { useSetViewPreferences, useUpdateView } from "../../api/mutations.ts";
import type { FilterChoices } from "../../lib/item-filters.ts";
import { useLayout } from "../../lib/layout.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Menu, type MenuItem } from "../ui/Menu.tsx";
import type { MenuOrigin } from "../ui/menu-origin.ts";
import { useToast } from "../ui/Toast.tsx";
import { DeleteViewDialog, RenameViewDialog } from "../views/EditViewDialogs.tsx";
import { SaveViewDialog } from "../views/SaveViewDialog.tsx";

export type ItemsViewProps = {
  view: ItemView;
  views: readonly ItemView[];
  preferencesReady: boolean;
};

type Editor = { definition: ItemQueryDefinition; choices: FilterChoices; revision?: number; dirty: boolean };
type Panel =
  | { action: "save" | "duplicate"; definition: ItemQueryDefinition; origin?: MenuOrigin }
  | { action: "rename" | "delete"; origin?: MenuOrigin };

export function ItemsViewHeading({ view, views, preferencesReady, editor }: ItemsViewProps & { editor?: Editor }) {
  const phone = useLayout() === "phone";
  const navigate = useNavigate({ from: "/items" });
  const router = useRouter();
  const client = useQueryClient();
  const preferences = useSetViewPreferences();
  const save = useUpdateView();
  const toast = useToast();
  const trigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const dirty = editor?.dirty === true;
  const blocker = useBlocker({
    disabled: !dirty,
    enableBeforeUnload: false,
    withResolver: true,
    shouldBlockFn: ({ current, next }) =>
      current.routeId === "/items" && next.routeId === "/items" && current.search.items !== next.search.items,
  });

  function open(action: Panel["action"], opener: HTMLElement | null, origin?: MenuOrigin) {
    returnFocus.current = opener;
    if (action === "rename" || action === "delete") {
      setPanel({ action, origin });
    } else if (editor) {
      const definition = action === "duplicate" ? view.definition : editor.definition;
      if (isRunnableDefinition(definition)) setPanel({ action, origin, definition });
    }
  }
  const close = () => setPanel(null);
  const dialogItem = (label: string, action: Panel["action"]): MenuItem => ({
    label,
    opensDialog: true,
    danger: action === "delete",
    disabled: (action === "save" || action === "duplicate") && !editor,
    onSelect: (origin) => open(action, trigger.current, origin),
  });
  const menu: MenuItem[] = [];
  if (phone) menu.push(dialogItem("Save as view…", "save"), { separator: true });
  if (!view.builtIn) menu.push(dialogItem("Rename view…", "rename"));
  if (isRunnableDefinition(view.definition)) menu.push(dialogItem("Duplicate view…", "duplicate"));
  menu.push({
    label: view.hidden ? "Show in inbox" : "Hide from inbox",
    disabled: !preferencesReady || preferences.isPending,
    onSelect: () =>
      preferences.mutate(
        {
          order: views.map(({ key }) => key),
          hidden: views
            .filter((entry) => (entry.key === view.key ? !entry.hidden : entry.hidden))
            .map(({ key }) => key),
        },
        { onError: () => toast.show({ tone: "danger", title: "Could not change views." }) },
      ),
  });
  if (!view.builtIn) menu.push(dialogItem("Delete view…", "delete"));

  const loadSaved = () => navigate({ search: true, hash: "", replace: true, resetScroll: false });
  function saveDraft() {
    if (!editor?.revision || !dirty || save.isPending) return;
    const hash = router.state.location.hash;
    save.mutate(
      { id: view.key, definition: editor.definition, revision: editor.revision },
      {
        onSuccess: () => {
          // A filter edit made while the request was in flight is a newer draft.
          if (router.state.location.hash === hash) void loadSaved();
        },
      },
    );
  }
  const saveButton = (
    <Button variant="primary" size={phone ? "lg" : "md"} loading={save.isPending} onClick={saveDraft}>
      Save
    </Button>
  );
  const saveAsButton = (
    <Button aria-haspopup="dialog" disabled={!editor} onClick={(event) => open("save", event.currentTarget)}>
      Save as view…
    </Button>
  );
  const stale = save.error instanceof ApiError && save.error.status === 409 && save.error.code === "stale_revision";
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h1 className="min-w-0 max-w-full flex-1 text-24 font-semibold leading-(--lh-tight) tracking-(--tracking-tight)">
          <Menu
            label={view.name}
            align="left"
            triggerRef={trigger}
            trigger={
              <Button
                variant="ghost"
                iconRight={ChevronDown}
                className="-ml-2 h-auto max-w-full px-2 py-1 text-24 font-semibold text-fg-1 any-pointer-coarse:min-h-(--touch-min)"
              >
                <bdi className="truncate">{view.name}</bdi>
              </Button>
            }
            items={menu}
          />
        </h1>
        {!phone && dirty && saveButton}
        {!phone && saveAsButton}
      </div>
      {dirty && save.isError && (
        <div className="mb-4 space-y-2">
          <p role="alert">{stale ? `${view.name} changed on another device.` : "Could not save view."}</p>
          {stale && (
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={() => {
                  void client.invalidateQueries({ queryKey: ["views"] });
                  void loadSaved();
                }}
              >
                Load saved view
              </Button>
              {phone && saveAsButton}
            </div>
          )}
        </div>
      )}
      {phone && dirty && (
        <div className="fixed inset-x-0 bottom-0 z-(--z-bar) border-t border-line-1 bg-surface pb-[env(safe-area-inset-bottom)]">
          <div className="flex items-center justify-between gap-3 px-5 py-2 text-14">
            Unsaved changes
            {saveButton}
          </div>
        </div>
      )}
      {editor && (panel?.action === "save" || panel?.action === "duplicate") && (
        <SaveViewDialog
          title={panel.action === "save" ? "Save as view" : "Duplicate view"}
          initialName={panel.action === "save" ? "" : `${view.name} copy`}
          definition={panel.definition}
          choices={editor.choices}
          origin={panel.origin}
          returnFocus={returnFocus}
          onClose={close}
          onSaved={(created) => {
            close();
            // Duplicate saved the stored filters. Leaving an edited original still needs confirmation.
            void navigate({ search: { items: created.key }, hash: "", ignoreBlocker: panel.action === "save" });
          }}
        />
      )}
      {panel?.action === "rename" && (
        <RenameViewDialog view={view} origin={panel.origin} returnFocus={returnFocus} onClose={close} />
      )}
      {panel?.action === "delete" && (
        <DeleteViewDialog
          view={view}
          origin={panel.origin}
          returnFocus={returnFocus}
          onClose={close}
          onDeleted={() => void navigate({ search: {}, hash: "", replace: true, ignoreBlocker: true })}
        />
      )}
      {blocker.status === "blocked" && (
        <Dialog
          open
          title={`Discard changes to ${view.name}?`}
          titleClassName="wrap-anywhere"
          description={null}
          onOpenChange={(open) => {
            if (!open) blocker.reset();
          }}
          actions={
            <>
              <Button data-autofocus onClick={blocker.reset}>
                Keep editing
              </Button>
              <Button variant="danger" onClick={blocker.proceed}>
                Discard changes
              </Button>
            </>
          }
        />
      )}
    </>
  );
}
