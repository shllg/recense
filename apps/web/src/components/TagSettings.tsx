import { type ItemView, isRunnableDefinition, type TagList, TagName, type TagView } from "@recense/contract";
import type { UseQueryResult } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Ellipsis, Tag } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError } from "../api/client.ts";
import { mutationMessage, useDeleteTag, useRenameTag } from "../api/mutations.ts";
import { plural } from "../lib/count.ts";
import { itemsTagLinkProps } from "../lib/item-query-url.ts";
import { referencesTag } from "../lib/item-views.ts";
import { tagTouchTarget } from "./TagLinks.tsx";
import { Button } from "./ui/Button.tsx";
import { Dialog } from "./ui/Dialog.tsx";
import { Icon } from "./ui/Icon.tsx";
import { IconButton } from "./ui/IconButton.tsx";
import { Menu } from "./ui/Menu.tsx";
import type { MenuOrigin } from "./ui/menu-origin.ts";
import { TextField } from "./ui/TextField.tsx";

type TagAction = { tag: TagView; action: "rename" | "delete"; origin?: MenuOrigin; opener: HTMLButtonElement | null };
function TagRow({ tag, open }: { tag: TagView; open: (action: TagAction) => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const label = `Actions for tag “${tag.name}”`;
  return (
    <li className="flex items-center gap-2 py-1 text-14">
      <Icon icon={Tag} size={14} />
      <span className="min-w-0 flex-1 wrap-anywhere">
        <Link {...itemsTagLinkProps(tag)} className={tagTouchTarget}>
          <bdi>{tag.name}</bdi>
        </Link>
      </span>
      <span className="text-fg-3">
        {tag.items} {plural(tag.items, "item")}
      </span>
      {tag.createdBy === "agent" && <span className="text-fg-3">Created by agent</span>}
      <Menu
        label={label}
        triggerRef={trigger}
        trigger={<IconButton label={label} icon={Ellipsis} tooltip={false} />}
        items={[
          {
            label: "Rename tag…",
            opensDialog: true,
            onSelect: (origin) => open({ tag, action: "rename", origin, opener: trigger.current }),
          },
          {
            label: "Delete tag…",
            opensDialog: true,
            danger: true,
            onSelect: (origin) => open({ tag, action: "delete", origin, opener: trigger.current }),
          },
        ]}
      />
    </li>
  );
}

export function TagSettings({
  list,
  views,
  viewsFailed,
}: {
  list: UseQueryResult<TagList>;
  views: ItemView[] | undefined;
  viewsFailed: boolean;
}) {
  const [panel, setPanel] = useState<TagAction | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const rename = useRenameTag();
  const remove = useDeleteTag();
  const formId = useId();
  const busy = useRef(false);
  const [inFlight, setInFlight] = useState(false);
  const [missing, setMissing] = useState(false);
  const pending = rename.isPending || remove.isPending;
  const tag = list.data?.tags.find((t) => t.id === panel?.tag.id) ?? panel?.tag;
  const renaming = panel?.action === "rename";
  const affected =
    panel?.action === "delete" && tag && views
      ? views.filter(
          (view) =>
            !view.builtIn &&
            isRunnableDefinition(view.definition) &&
            referencesTag(view.definition.where, (id) => id === tag.id),
        )
      : [];
  const gone = !!panel && (missing || (!!list.data && !list.data.tags.some((t) => t.id === panel.tag.id)));
  useEffect(() => {
    if (!gone || inFlight) return;
    returnFocus.current = heading.current;
    setPanel(null);
  }, [gone, inFlight]);
  const close = () => {
    if (!busy.current) setPanel(null);
  };
  function open(action: TagAction) {
    returnFocus.current = action.opener;
    setName(action.tag.name);
    setError("");
    setMissing(false);
    setPanel(action);
  }
  async function save() {
    if (!tag || busy.current) return;
    busy.current = true;
    setInFlight(true);
    try {
      if (renaming) {
        const parsed = TagName.safeParse(name);
        if (!parsed.success) {
          setError(parsed.error.issues[0]?.message ?? "Enter a tag name.");
          return;
        }
        await rename.mutateAsync({ id: tag.id, name: parsed.data });
      } else {
        await remove.mutateAsync(tag.id);
        returnFocus.current = heading.current;
      }
      setPanel(null);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "not_found") setMissing(true);
      setError(mutationMessage(cause as Error));
    } finally {
      busy.current = false;
      setInFlight(false);
    }
  }
  return (
    <section aria-labelledby="tags-settings" className="mt-10">
      <h2 id="tags-settings" ref={heading} tabIndex={-1} className="mb-4 text-16 font-semibold">
        Tags
      </h2>
      {list.isPending && <p role="status">Loading tags…</p>}
      {list.data === undefined && list.isError && (
        <>
          <p role="alert">Could not load tags.</p>
          <Button onClick={() => void list.refetch()}>Retry</Button>
        </>
      )}
      {list.data?.tags.length === 0 && (
        <p className="text-14 text-fg-3">No tags yet. Add one with Edit tags… in a review's or pub's menu.</p>
      )}
      {!!list.data?.tags.length && (
        <ul className="m-0 list-none divide-y divide-line-1 p-0">
          {list.data.tags.map((tag) => (
            <TagRow key={tag.id} tag={tag} open={open} />
          ))}
        </ul>
      )}
      {panel && tag && (
        <Dialog
          open
          origin={panel.origin}
          returnFocus={returnFocus}
          preferReturnFocus
          onOpenChange={(next) => !next && close()}
          title={renaming ? "Rename tag" : `Delete tag "${tag.name}"?`}
          titleClassName="wrap-anywhere"
          description={
            renaming ? null : (
              <>
                <span>
                  {tag.items === 0
                    ? "No item has this tag."
                    : `${tag.items} ${plural(tag.items, "item loses", "items lose")} this tag.`}
                </span>
                {!views && (
                  <span className="mt-2 block" role="status">
                    {viewsFailed ? "Could not check which views use this tag." : "Checking views…"}
                  </span>
                )}
                {affected.length > 0 && (
                  <span className="mt-2 block">
                    This tag is used by {affected.length} {plural(affected.length, "view")}.{" "}
                    {new Intl.ListFormat("en-GB").format(affected.map((view) => view.name))} will need new filters.
                  </span>
                )}
              </>
            )
          }
          actions={
            <>
              <Button variant="ghost" data-autofocus={renaming ? undefined : true} disabled={pending} onClick={close}>
                Cancel
              </Button>
              {renaming ? (
                <Button type="submit" form={formId} variant="primary" loading={pending}>
                  Rename tag
                </Button>
              ) : (
                <Button
                  variant="danger"
                  disabled={!views && !viewsFailed}
                  loading={pending}
                  onClick={() => void save()}
                >
                  Delete tag
                </Button>
              )}
            </>
          }
        >
          {renaming ? (
            <form
              id={formId}
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <TextField
                data-autofocus
                label="Tag name"
                dir="auto"
                value={name}
                disabled={pending}
                error={error || undefined}
                onChange={(event) => {
                  setName(event.target.value);
                  setError("");
                }}
              />
            </form>
          ) : (
            error && <p role="alert">{error}</p>
          )}
        </Dialog>
      )}
    </section>
  );
}
