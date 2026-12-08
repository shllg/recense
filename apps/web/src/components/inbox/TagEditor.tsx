import { type ItemTag, LIMITS, TagName, tagNameKey } from "@recense/contract";
import { useQuery } from "@tanstack/react-query";
import { type RefObject, useRef, useState } from "react";
import { mutationMessage, useChangeItemTags, useCreateTag } from "../../api/mutations.ts";
import { tagsQuery } from "../../api/queries.ts";
import { useLayout } from "../../lib/layout.ts";
import { Button } from "../ui/Button.tsx";
import { Checkbox } from "../ui/Checkbox.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import type { MenuOrigin } from "../ui/menu-origin.ts";
import { Sheet } from "../ui/Sheet.tsx";
import { TextField } from "../ui/TextField.tsx";

const description = "Agents on this item's machine can read its tags.";

export function TagEditor({
  itemId,
  tags,
  origin,
  returnFocus,
  close,
}: {
  itemId: string;
  tags: ItemTag[];
  origin: MenuOrigin | null;
  returnFocus: RefObject<HTMLElement | null>;
  close: () => void;
}) {
  const phone = useLayout() === "phone";
  const list = useQuery(tagsQuery());
  const create = useCreateTag();
  const change = useChangeItemTags(itemId);
  const [search, setSearch] = useState("");
  const [edits, setEdits] = useState(new Map<string, boolean>());
  const [newNames, setNewNames] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const boxes = useRef(new Map<string, HTMLInputElement>());

  const assigned = new Map(tags.map(({ id, addedBy }) => [id, addedBy]));
  const existing = list.data?.tags ?? [];
  const existingKeys = new Set(existing.map((tag) => tagNameKey(tag.name)));
  const newKeys = new Set(newNames.map(tagNameKey));
  const parsed = TagName.safeParse(search);
  const searchKey = tagNameKey(parsed.success ? parsed.data : search);
  const canCreate = !!search && !existingKeys.has(searchKey) && !newKeys.has(searchKey);
  const rows = [
    ...existing.map(({ id, name }) => {
      const saved = assigned.get(id);
      const edit = newKeys.has(tagNameKey(name)) || edits.get(id);
      return {
        id,
        name,
        reviewer: edit ?? saved?.includes("reviewer") ?? false,
        agent: edit !== false && (saved?.includes("agent") ?? false),
      };
    }),
    ...newNames
      .filter((name) => !existingKeys.has(tagNameKey(name)))
      .map((name) => ({ id: null, name, reviewer: true, agent: false })),
  ];
  if (newNames.length)
    rows.sort((a, b) => {
      const left = Array.from(tagNameKey(a.name), (c) => c.codePointAt(0) ?? 0);
      const right = Array.from(tagNameKey(b.name), (c) => c.codePointAt(0) ?? 0);
      for (const [i, point] of left.entries()) {
        const other = right[i];
        if (other === undefined) return 1;
        if (point !== other) return point - other;
      }
      return left.length - right.length;
    });
  const dismiss = () => {
    if (!busy.current) close();
  };
  function toggle(id: string | null, name: string, checked: boolean) {
    setError("");
    if (id) {
      setEdits((current) => {
        const next = new Map(current);
        if (checked === assigned.has(id)) next.delete(id);
        else next.set(id, checked);
        return next;
      });
    }
    if (!checked) setNewNames((current) => current.filter((n) => tagNameKey(n) !== tagNameKey(name)));
  }
  async function save() {
    if (busy.current || !list.data) return;
    const selected = rows.filter((row) => row.reviewer || row.agent);
    if (selected.length > LIMITS.itemTags) {
      setError(`A review or pub can carry at most ${LIMITS.itemTags} tags. Remove one first.`);
      return;
    }
    busy.current = true;
    setSaving(true);
    setError("");
    const fail = (reason: unknown) => setError(mutationMessage(reason as Error));
    try {
      const fresh = selected.filter((row) => row.id === null);
      const created = await Promise.allSettled(fresh.map((row) => create.mutateAsync(row.name)));
      const createFailure = created.find((result) => result.status === "rejected");
      if (createFailure) {
        fail(createFailure.reason);
        return;
      }
      const createdIds = created.map((result) => (result.status === "fulfilled" ? result.value.id : ""));
      const unchecked = [...edits].filter(([id, checked]) => !checked && assigned.has(id)).map(([id]) => id);
      // A create can answer with an existing tag's id, so `add` holds each id once. A staged name is the
      // reviewer's last act: it wins over an earlier uncheck of the tag it resolved to.
      const additions = [
        ...new Set([
          ...selected.flatMap(({ id, reviewer }) =>
            id && reviewer && !assigned.get(id)?.includes("reviewer") ? [id] : [],
          ),
          ...createdIds.filter((id) => !assigned.get(id)?.includes("reviewer") || unchecked.includes(id)),
        ]),
      ];
      const removals = unchecked.filter((id) => !additions.includes(id) && !selected.some((row) => row.id === id));
      if (additions.length || removals.length) {
        try {
          await change.mutateAsync({ add: additions, remove: removals });
        } catch (reason) {
          fail(reason);
          return;
        }
      }
      close();
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  const actions = (
    <>
      <Button variant="ghost" size={phone ? "lg" : "md"} onClick={dismiss} disabled={saving}>
        Cancel
      </Button>
      <Button
        variant="primary"
        size={phone ? "lg" : "md"}
        onClick={() => void save()}
        loading={saving}
        disabled={!list.data || list.isError}
      >
        Save tags
      </Button>
    </>
  );
  const content = (
    <div className="flex flex-col gap-2">
      <TextField
        ref={input}
        data-autofocus
        aria-label="Find or create a tag"
        placeholder="Find or create a tag"
        value={search}
        disabled={saving}
        onChange={(event) => setSearch(event.target.value)}
        error={search && !parsed.success ? parsed.error.issues[0]?.message : undefined}
      />
      {list.isPending && <p role="status">Loading tags…</p>}
      {list.isError && (
        <>
          <p role="alert">Could not load tags.</p>
          <Button onClick={() => void list.refetch()}>Retry</Button>
        </>
      )}
      {list.data && (
        <div className="flex max-h-[45dvh] flex-col gap-1 overflow-y-auto p-1">
          {rows
            .filter((row) => tagNameKey(row.name).includes(searchKey))
            .map(({ id, name, reviewer, agent }) => (
              <div key={id ?? `new:${name}`} className="flex flex-wrap items-center gap-x-2">
                <Checkbox
                  ref={(box) => {
                    if (!id) return;
                    if (box) boxes.current.set(id, box);
                    else boxes.current.delete(id);
                  }}
                  label={<bdi className="wrap-anywhere">{name}</bdi>}
                  aria-label={name}
                  description={agent ? (reviewer ? "You and agent" : "Agent") : reviewer ? "You" : undefined}
                  checked={reviewer || agent}
                  disabled={saving}
                  className="min-h-8 min-w-0 flex-1 basis-40 items-center [@media(pointer:coarse)]:min-h-11 [&>span:last-child]:min-w-0"
                  onChange={(event) => toggle(id, name, event.target.checked)}
                />
                {id && agent && !reviewer && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="shrink-0 [@media(pointer:coarse)]:min-h-11"
                    aria-label={`Add as mine, ${name}`}
                    disabled={saving}
                    onClick={() => {
                      boxes.current.get(id)?.focus();
                      setError("");
                      setEdits((current) => new Map(current).set(id, true));
                    }}
                  >
                    Add as mine
                  </Button>
                )}
              </div>
            ))}
          {canCreate && (
            <Button
              className="[@media(pointer:coarse)]:min-h-11"
              disabled={!parsed.success || saving}
              onClick={() => {
                if (!parsed.success) return;
                const added = parsed.data;
                setNewNames((current) => [...current, added]);
                setSearch("");
                setError("");
                input.current?.focus();
              }}
            >
              Create "{search}"
            </Button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-13 text-danger-fg">
          {error}
        </p>
      )}
    </div>
  );
  return phone ? (
    <Sheet
      open
      side="bottom"
      title="Edit tags"
      description={description}
      initialFocus={input}
      returnFocus={() => returnFocus.current}
      onOpenChange={(next) => !next && dismiss()}
      footer={<div className="flex justify-end gap-2">{actions}</div>}
    >
      {content}
    </Sheet>
  ) : (
    <Dialog
      open
      origin={origin}
      returnFocus={returnFocus}
      preferReturnFocus
      onOpenChange={(next) => !next && dismiss()}
      title="Edit tags"
      description={description}
      contentClassName="w-[min(320px,92%)]"
      actions={actions}
    >
      {content}
    </Dialog>
  );
}
