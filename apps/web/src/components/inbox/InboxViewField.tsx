import { LIMITS } from "@recense/contract";
import { Link } from "@tanstack/react-router";
import { ChevronDown, List, Pencil, Plus, Settings, X } from "lucide-react";
import { type Ref, useId } from "react";
import type { useInboxView } from "../../lib/inbox-view.tsx";
import { editViewLink } from "../../lib/item-query-url.ts";
import { useLayout } from "../../lib/layout.ts";
import { useShortcutHints } from "../../lib/use-shortcut.tsx";
import { Button, type ButtonProps } from "../ui/Button.tsx";
import { FieldMessage } from "../ui/field.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Menu, type MenuItem } from "../ui/Menu.tsx";
import { RadioGroup } from "../ui/RadioGroup.tsx";
import { Sheet } from "../ui/Sheet.tsx";
import { TextField } from "../ui/TextField.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";

function ViewButton({ hint, children, ...props }: ButtonProps & { hint?: string }) {
  return (
    <Tooltip content="Switch view" kbd={hint}>
      <Button {...props} variant="ghost" size="sm" iconRight={ChevronDown} className="min-w-0 max-w-[40%] gap-0.5 px-1">
        <span className="min-w-0 truncate">{children}</span>
      </Button>
    </Tooltip>
  );
}

export function InboxViewField({
  state: { view, viewKey, views, viewsQuery, filter, search, updateView },
  open,
  onOpenChange,
  onOpenItems,
  inputRef,
  clearSearch,
  shortcutsAvailable,
}: {
  state: ReturnType<typeof useInboxView>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenItems?: () => void;
  inputRef: Ref<HTMLInputElement>;
  clearSearch: () => void;
  shortcutsAvailable: boolean;
}) {
  const phone = useLayout() === "phone";
  const hint = useShortcutHints();
  const filterHint = shortcutsAvailable ? hint("inbox.filter") : {};
  const name = view?.name ?? "Choose a view";
  const label = `Switch view, ${name}`;
  const trigger = (
    <ViewButton aria-label={label} aria-keyshortcuts={filterHint["aria-keyshortcuts"]} hint={filterHint.kbd}>
      <bdi>{name}</bdi>
    </ViewButton>
  );
  const options = views?.filter((view) => !view.hidden).map(({ key, name }) => ({ value: key, label: name }));
  const status = !options && (
    <p role={viewsQuery.isError ? "alert" : "status"} className="px-2.5 py-2 text-13 text-fg-2">
      {viewsQuery.isError ? "Could not load views." : "Loading views…"}
    </p>
  );
  const retry = !options && viewsQuery.isError ? () => void viewsQuery.refetch() : undefined;
  const choose = (viewKey: string) => {
    updateView({ viewKey, filter: "" });
    onOpenChange(false);
  };
  const viewItems: MenuItem[] = [];
  if (options) {
    viewItems.push({
      radioGroup: {
        label: "Views",
        value: viewKey,
        items: options.map(({ value, label }) => ({ value, label: <bdi className="min-w-0 truncate">{label}</bdi> })),
        onValueChange: choose,
      },
    });
  } else if (retry) {
    viewItems.push({ label: "Retry", keepOpen: true, onSelect: retry });
  }
  const errorId = useId();
  const itemsLink = { to: "/items", search: { items: viewKey, search: search.data }, onClick: onOpenItems } as const;

  const links = [
    { label: "Open items", icon: List, props: itemsLink },
    ...(view && !view.builtIn ? [{ label: "Edit view…", icon: Pencil, props: editViewLink(view.key) }] : []),
    { label: "New view…", icon: Plus, props: { to: "/items", state: { itemsFocus: "add" } } as const },
    { label: "Manage views…", icon: Settings, props: { to: "/settings", hash: "views" } as const },
  ];
  const follow = () => {
    onOpenChange(false);
    onOpenItems?.();
  };
  return (
    <div className="space-y-1.5">
      <fieldset
        aria-label="Inbox view and search"
        className="m-0 flex min-w-0 items-center rounded-sm border border-line-2 bg-surface p-0 shadow-inset has-[input:focus]:border-line-focus has-[input:focus]:shadow-[0_0_0_3px_var(--accent-tint-2)] any-pointer-coarse:[&_:is(a,button,input)]:min-h-(--touch-min) any-pointer-coarse:[&_:is(a,button)]:min-w-(--touch-min)"
      >
        {phone ? (
          <Sheet side="bottom" title="Switch view" open={open} onOpenChange={onOpenChange} trigger={trigger}>
            {status}
            {retry && (
              <Button className="min-h-[44px]" onClick={retry}>
                Retry
              </Button>
            )}
            {options && (
              <RadioGroup
                variant="plain"
                label="Views"
                className="[&>legend]:sr-only [&>label]:min-h-[44px] [&>label]:items-center [&>label]:wrap-anywhere"
                options={options}
                value={viewKey}
                onSelect={choose}
              />
            )}
            <div className="space-y-1 border-t border-line-1 pt-3">
              {links.map(({ label, icon, props }) => (
                <Button
                  key={label}
                  asChild
                  variant="ghost"
                  icon={icon}
                  className="min-h-[44px] w-full justify-start px-1"
                >
                  <Link {...props} onClick={follow}>
                    {label}
                  </Link>
                </Button>
              ))}
            </div>
          </Sheet>
        ) : (
          <Menu
            label={label}
            trigger={trigger}
            align="left"
            open={open}
            onOpenChange={onOpenChange}
            items={[
              ...viewItems,
              { separator: true },
              ...links.map(({ label, icon, props }) => ({
                label,
                icon,
                asChild: true,
                children: (
                  <Link {...props} onClick={onOpenItems}>
                    {label}
                  </Link>
                ),
              })),
            ]}
          >
            {status}
          </Menu>
        )}
        <TextField
          ref={inputRef}
          size="sm"
          aria-label="Search items"
          aria-keyshortcuts={shortcutsAvailable ? hint("inbox.search")["aria-keyshortcuts"] : undefined}
          placeholder="Search items"
          aria-invalid={search.success ? undefined : true}
          aria-describedby={search.success ? undefined : errorId}
          maxLength={LIMITS.doneQueryChars}
          value={filter}
          onChange={(event) => updateView({ filter: event.target.value })}
          className="min-w-0 flex-[1_0_4rem] [&_input]:border-0 [&_input]:bg-transparent [&_input]:px-1 [&_input]:shadow-none [&_input:focus]:shadow-none [&_input[aria-invalid]:focus]:shadow-none"
        />
        {filter && <IconButton label="Clear search" icon={X} size="sm" onClick={clearSearch} />}
        <IconButton asChild label="Open items" icon={List} size="sm">
          <Link {...itemsLink} />
        </IconButton>
      </fieldset>
      {!search.success && <FieldMessage id={errorId} error={`Use at most ${LIMITS.doneQueryWords} words.`} />}
    </div>
  );
}
