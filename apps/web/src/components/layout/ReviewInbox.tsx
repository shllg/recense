import { useEffect, useRef, useState } from "react";
import { useLayout } from "../../lib/layout.ts";
import { InboxSheetShortcuts, useShortcut } from "../../lib/use-shortcut.tsx";
import { Inbox } from "../../routes/inbox.tsx";
import { InboxRail } from "../inbox/InboxRail.tsx";
import { Sheet } from "../ui/Sheet.tsx";

export function ReviewInbox({
  collapsed,
  onCollapsedChange,
}: {
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
}) {
  const layout = useLayout();
  const [open, setOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const showInbox = useRef<HTMLButtonElement>(null);
  const focusSearch = useRef(false);
  const openedReview = useRef(false);
  const mountedInbox = (layout === "desktop" && !collapsed) || (layout === "tablet" && open);
  useShortcut(
    "inbox.search",
    () => {
      focusSearch.current = true;
      if (layout === "tablet") setOpen(true);
      else onCollapsedChange(false);
      return true;
    },
    { enabled: !mountedInbox },
  );
  useEffect(() => {
    if (layout !== "tablet") setOpen(false);
  }, [layout]);
  useEffect(() => {
    if (open) openedReview.current = false;
  }, [open]);
  if (layout === "desktop" && !collapsed)
    return (
      <aside
        aria-label="Inbox"
        data-testid="inbox-pane"
        className="flex min-h-0 w-(--inbox-w) shrink-0 flex-col bg-app"
      >
        <Inbox
          surface="pane"
          compact
          onCollapse={() => onCollapsedChange(true)}
          searchRef={(node) => {
            search.current = node;
            if (node && focusSearch.current) {
              focusSearch.current = false;
              node.focus();
            }
          }}
        />
      </aside>
    );
  return (
    <>
      <InboxRail showRef={showInbox} onShow={() => (layout === "tablet" ? setOpen(true) : onCollapsedChange(false))} />
      {layout === "tablet" && (
        <Sheet
          data-inbox-keys
          side="left"
          title="Inbox"
          open={open}
          onOpenChange={(value) => {
            setOpen(value);
            if (!value) focusSearch.current = false;
          }}
          initialFocus={focusSearch.current ? search : undefined}
          returnFocus={() => {
            if (!openedReview.current) return null;
            const active = document.activeElement;
            if (
              active instanceof HTMLElement &&
              active !== document.body &&
              active.isConnected &&
              !active.closest('[role="dialog"]:not([data-review-overlay])')
            )
              return active;
            // The sheet can keep focus until its exit finishes, even after the notice mounted.
            return (
              document.querySelector<HTMLElement>("main [data-review-overlay] [data-autofocus]") ?? showInbox.current
            );
          }}
        >
          <InboxSheetShortcuts value={true}>
            <Inbox
              surface="sheet"
              compact
              hideHead
              searchRef={search}
              onOpen={() => {
                openedReview.current = true;
                focusSearch.current = false;
                setOpen(false);
              }}
            />
          </InboxSheetShortcuts>
        </Sheet>
      )}
    </>
  );
}
