import { type ItemTag, LIMITS, TagName, tagNameKey } from "@recense/contract";
import { useQuery } from "@tanstack/react-query";
import { type RefObject, useRef, useState } from "react";
import { mutationMessage, useAddItemTag, useCreateTag, useRemoveItemTag } from "../../api/mutations.ts";
import { tagsQuery } from "../../api/queries.ts";
import { useLayout } from "../../lib/layout.ts";
import { Button } from "../ui/Button.tsx";
import { Checkbox } from "../ui/Checkbox.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import type { MenuOrigin } from "../ui/menu-origin.ts";
import { Sheet } from "../ui/Sheet.tsx";
import { TextField } from "../ui/TextField.tsx";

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
  const add = useAddItemTag(itemId);
  const remove = useRemoveItemTag(itemId);
  const [search, setSearch] = useState("");
  const [edits, setEdits] = useState(new Map<string, boolean>());
  const [newNames, setNewNames] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  const assigned = new Set(tags.map((tag) => tag.id));
  const existing = list.data?.tags ?? [];
  const existingKeys = new Set(existing.map((tag) => tagNameKey(tag.name)));
  const newKeys = new Set(newNames.map(tagNameKey));
  const parsed = TagName.safeParse(search);
  const searchKey = tagNameKey(parsed.success ? parsed.data : search);
  const canCreate = !!search && !existingKeys.has(searchKey) && !newKeys.has(searchKey);
  const rows = [
    ...existing.map(({ id, name }) => ({
      id,
      name,
      checked: edits.get(id) ?? (assigned.has(id) || newKeys.has(tagNameKey(name))),
    })),
    ...newNames
      .filter((name) => !existingKeys.has(tagNameKey(name)))
      .map((name) => ({ id: null, name, checked: true })),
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
  async function save() {
    if (busy.current || !list.data) return;
    const selected = rows.filter((row) => row.checked);
    if (selected.length > LIMITS.itemTags) {
      setError(`A review or pub can carry at most ${LIMITS.itemTags} tags. Remove one first.`);
      return;
    }
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      for (const [id, checked] of edits) if (!checked && assigned.has(id)) await remove.mutateAsync(id);
      const additions: string[] = [];
      for (const row of selected) {
        const id = row.id ?? (await create.mutateAsync(row.name)).id;
        if (!assigned.has(id)) additions.push(id);
      }
      for (const id of additions) await add.mutateAsync(id);
      close();
    } catch (cause) {
      setError(mutationMessage(cause as Error));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  const actions = (
    <>
      <Button variant="ghost" onClick={dismiss} disabled={saving}>
        Cancel
      </Button>
      <Button variant="primary" onClick={() => void save()} loading={saving} disabled={!list.data || list.isError}>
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
            .map(({ id, name, checked }) => (
              <Checkbox
                key={id ?? `new:${name}`}
                label={<bdi className="wrap-anywhere">{name}</bdi>}
                checked={checked}
                disabled={saving}
                className="min-h-8 items-center"
                onChange={(event) => {
                  setError("");
                  if (id) setEdits(new Map(edits).set(id, event.target.checked));
                  if (!event.target.checked) setNewNames(newNames.filter((n) => tagNameKey(n) !== tagNameKey(name)));
                }}
              />
            ))}
          {canCreate && (
            <Button
              disabled={!parsed.success || saving}
              onClick={() => {
                if (!parsed.success) return;
                setNewNames([...newNames, parsed.data]);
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
      description={null}
      contentClassName="w-[min(320px,92%)]"
      actions={actions}
    >
      {content}
    </Dialog>
  );
}
