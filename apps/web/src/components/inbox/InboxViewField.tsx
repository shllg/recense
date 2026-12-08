import { LIMITS } from "@recense/contract";
import { Link } from "@tanstack/react-router";
import { ChevronDown, List, X } from "lucide-react";
import { type Ref, useId } from "react";
import type { useInboxView } from "../../lib/inbox-view.tsx";
import { useLayout } from "../../lib/layout.ts";
import { useShortcutHints } from "../../lib/use-shortcut.tsx";
import { Button, type ButtonProps } from "../ui/Button.tsx";
import { FieldMessage } from "../ui/field.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Menu } from "../ui/Menu.tsx";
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
  state: { view, views, filter, search, updateView },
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
  const label = `Switch view, ${view.name}`;
  const trigger = (
    <ViewButton aria-label={label} aria-keyshortcuts={filterHint["aria-keyshortcuts"]} hint={filterHint.kbd}>
      {view.name}
    </ViewButton>
  );
  const options = views.map(({ key, name }) => ({ value: key, label: name }));
  const choose = (viewKey: string) => {
    updateView({ viewKey, filter: "" });
    onOpenChange(false);
  };
  const errorId = useId();
  const itemsLink = { to: "/items", search: { items: view.key, search: search.data }, onClick: onOpenItems } as const;

  return (
    <div className="space-y-1.5">
      <fieldset
        aria-label="Inbox view and search"
        className="m-0 flex min-w-0 items-center rounded-sm border border-line-2 bg-surface p-0 shadow-inset has-[input:focus]:border-line-focus has-[input:focus]:shadow-[0_0_0_3px_var(--accent-tint-2)] any-pointer-coarse:[&_:is(a,button,input)]:min-h-(--touch-min) any-pointer-coarse:[&_:is(a,button)]:min-w-(--touch-min)"
      >
        {phone ? (
          <Sheet side="bottom" title="Switch view" open={open} onOpenChange={onOpenChange} trigger={trigger}>
            <RadioGroup
              variant="plain"
              label="Views"
              className="[&>legend]:sr-only [&>label]:min-h-[44px] [&>label]:items-center"
              options={options}
              value={view.key}
              onSelect={choose}
            />
            <Button asChild variant="ghost" icon={List} className="min-h-[44px] w-full justify-start px-1">
              <Link {...itemsLink}>Open items</Link>
            </Button>
          </Sheet>
        ) : (
          <Menu
            label={label}
            trigger={trigger}
            align="left"
            open={open}
            onOpenChange={onOpenChange}
            items={[
              { radioGroup: { value: view.key, items: options, onValueChange: choose } },
              { separator: true },
              { label: "Open items", icon: List, asChild: true, children: <Link {...itemsLink}>Open items</Link> },
            ]}
          />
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
