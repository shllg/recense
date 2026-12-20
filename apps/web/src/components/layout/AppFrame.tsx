import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import {
  ChevronLeft,
  Download,
  Ellipsis,
  FileDown,
  Inbox,
  Link as LinkIcon,
  List,
  MessageSquarePlus,
  QrCode,
  RefreshCw,
  RotateCw,
  Search,
  Settings,
  Smartphone,
} from "lucide-react";
import { type ComponentProps, type CSSProperties, type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { settingsQuery } from "../../api/queries.ts";
import { useAppUpdate } from "../../lib/app-update.ts";
import { useLayout } from "../../lib/layout.ts";
import { layoutStore, readingMeasure, useLayoutPreferences, useReadingLayout } from "../../lib/layout-store.ts";
import { requestPairingFromLink } from "../../lib/pairing-intent.ts";
import { useRefresh } from "../../lib/refresh.ts";
import { copyLink, itemLink, PublicOrigin } from "../../lib/review-link.ts";
import { useItemsBackLink } from "../../lib/use-items-back-link.ts";
import { ShortcutProvider, useRunShortcut } from "../../lib/use-shortcut.tsx";
import { CommandPalette } from "../CommandPalette.tsx";
import { changesItems, readingWidthItems, textSizeItems, ViewMenu } from "../review/LayoutControls.tsx";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Menu, type MenuItem } from "../ui/Menu.tsx";
import { useToast } from "../ui/Toast.tsx";
import { cn } from "../ui/utils.ts";
import { MoreMenuItems, type ReviewFrameActions, ReviewFrameContext } from "./more-menu.ts";
import { PaletteButton } from "./PaletteButton.tsx";
import { UpdateGateContext, useUpdateGate } from "./UpdateGate.tsx";

export function AppFrame(props: ComponentProps<typeof AppFrameContent>) {
  return (
    <ShortcutProvider>
      <AppFrameContent {...props} />
      <CommandPalette />
    </ShortcutProvider>
  );
}

function AppFrameContent({
  review,
  children,
}: {
  review?: { linksReady: boolean; id: string; questionsFullscreen?: boolean };
  children: ReactNode;
}) {
  const layout = useLayout();
  const runShortcut = useRunShortcut();
  const preferences = useLayoutPreferences();
  const reading = useReadingLayout();
  const router = useRouter();
  const itemsLink = useItemsBackLink(!!review);
  const toast = useToast();
  const { refresh, busy } = useRefresh();
  const update = useAppUpdate();
  // Menu-opened dialogs return focus to this trigger.
  const localMoreRef = useRef<HTMLButtonElement>(null);
  const [actions, setActions] = useState<ReviewFrameActions>();
  const reviewFrame = useMemo(() => ({ setActions, menuTrigger: localMoreRef }), []);
  const gate = useUpdateGate(localMoreRef);
  const updateItems: MenuItem[] =
    update.state === "available"
      ? [{ label: "Update available", icon: Download, opensDialog: true, onSelect: () => gate.request("update") }]
      : update.state === "reload-needed"
        ? [
            {
              label: "Reload to finish the update",
              icon: RotateCw,
              opensDialog: true,
              onSelect: () => gate.request("reload"),
            },
          ]
        : [];
  const refreshItem: MenuItem = { label: "Refresh", icon: RefreshCw, disabled: busy, onSelect: () => void refresh() };
  const client = useQueryClient();
  // Read at click time. A failed refetch keeps the last loaded origin.
  const getPublicOrigin = useCallback(() => client.getQueryData(settingsQuery().queryKey)?.publicOrigin, [client]);
  const copyPageLink = () => {
    if (!review) return;
    return copyLink(
      (origin) => itemLink(router, review.id, origin),
      toast.show,
      getPublicOrigin,
      "Could not copy the link. Copy it from the address bar.",
    );
  };
  const items: MenuItem = { label: "Items", icon: List, asChild: true, children: <Link to="/items">Items</Link> };
  const devices: MenuItem = {
    label: "Devices",
    icon: Smartphone,
    asChild: true,
    children: <Link to="/devices">Devices</Link>,
  };
  const settings: MenuItem = {
    label: "Settings",
    icon: Settings,
    asChild: true,
    children: <Link to="/settings">Settings</Link>,
  };
  const [diffItems, setDiffItems] = useState<MenuItem[]>();
  const phoneDiff = layout === "phone" && diffItems ? diffItems : undefined;
  const menuItems: MenuItem[] = review
    ? [
        ...updateItems,
        ...(phoneDiff?.length ? [...phoneDiff, { separator: true } as const] : []),
        refreshItem,
        {
          label: "Search reviews and commands",
          icon: Search,
          opensDialog: true,
          onSelect: () => void runShortcut("palette.open"),
        },
        { label: "Copy link", icon: LinkIcon, disabled: !review.linksReady, onSelect: copyPageLink },
        ...(actions?.opinions?.issue ? [actions.opinions.issue] : []),
        ...(actions?.onCommentReview
          ? [{ label: "Comment on review", icon: MessageSquarePlus, onSelect: actions.onCommentReview }]
          : []),
        ...(actions?.onDownload
          ? [{ label: "Download", icon: FileDown, opensDialog: true, onSelect: actions.onDownload }]
          : actions?.downloadHref
            ? [
                {
                  label: "Download",
                  icon: FileDown,
                  asChild: true,
                  children: (
                    <a href={actions.downloadHref} download>
                      Download
                    </a>
                  ),
                },
              ]
            : []),
        { separator: true },
        ...(actions?.opinions?.revoke ? [actions.opinions.revoke, { separator: true } as const] : []),
        ...textSizeItems(preferences),
        ...changesItems(preferences),
        ...(layout !== "phone" ? readingWidthItems(preferences) : []),
        { heading: "Long lines" },
        {
          radioGroup: {
            label: "Long lines",
            segmented: true,
            value: preferences.wrap ? "wrap" : "scroll",
            onValueChange: (value) => {
              if (value === "scroll" || value === "wrap") layoutStore.update({ wrap: value === "wrap" });
            },
            items: [
              { value: "scroll", label: "Scroll" },
              { value: "wrap", label: "Wrap" },
            ],
          },
        },
        ...(phoneDiff
          ? [
              { heading: "Agent notes" },
              {
                radioGroup: {
                  label: "Agent notes",
                  segmented: true,
                  value: preferences.notes ? "show" : "hide",
                  onValueChange: (value: string) => {
                    if (value === "hide" || value === "show") layoutStore.update({ notes: value === "show" });
                  },
                  items: [
                    { value: "hide", label: "Hide" },
                    { value: "show", label: "Show" },
                  ],
                },
              },
            ]
          : []),
        { separator: true },
        { label: "Inbox", icon: Inbox, asChild: true, children: <Link to="/">Inbox</Link> },
        items,
        devices,
        settings,
      ]
    : [
        ...updateItems,
        refreshItem,
        {
          label: "Search reviews and commands",
          icon: Search,
          opensDialog: true,
          onSelect: () => void runShortcut("palette.open"),
        },
        items,
        devices,
        settings,
        {
          label: "Pair a device",
          icon: QrCode,
          asChild: true,
          children: (
            <Link to="/devices/pair" onClick={(event) => requestPairingFromLink(event, router.history.location)}>
              Pair a device
            </Link>
          ),
        },
      ];
  return (
    <div
      className="em-app flex h-dvh min-h-0 flex-col bg-app"
      style={
        {
          "--reader-prose-size": `${reading.proseSize}px`,
          "--reader-measure": readingMeasure[reading.readingWidth],
          "--reader-code-size": `${reading.codePx}px`,
        } as CSSProperties
      }
    >
      {!(layout === "phone" && review?.questionsFullscreen) && (
        <header
          className={cn(
            "relative flex shrink-0 items-center justify-between border-b border-line-1 bg-app pr-2 pl-4",
            layout === "phone"
              ? "h-[calc(var(--topbar-h)+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)]"
              : "h-(--topbar-h)",
          )}
        >
          {layout === "phone" && review ? (
            <Link
              {...(itemsLink || { to: "/" })}
              className="inline-flex min-h-11 items-center gap-1 text-13 font-medium text-fg-2 no-underline hover:text-fg-1"
            >
              <Icon icon={ChevronLeft} size={20} />
              {itemsLink ? "Items" : "Inbox"}
            </Link>
          ) : (
            <div className="flex items-center gap-4">
              <Link
                to="/"
                className="font-mono text-15 font-medium leading-none text-fg-3 no-underline hover:text-fg-1"
              >
                recense
              </Link>
              {itemsLink && (
                <Link
                  {...itemsLink}
                  className="inline-flex text-13 text-fg-2 [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:items-center"
                >
                  Back to items
                </Link>
              )}
            </div>
          )}
          {layout !== "phone" && <PaletteButton />}
          {layout === "phone" ? (
            <Menu
              label="More"
              size="lg"
              triggerRef={localMoreRef}
              onOpenChange={actions?.opinions?.onOpenChange}
              trigger={<IconButton label="More" icon={Ellipsis} size="lg" tooltip={false} />}
              items={menuItems}
            />
          ) : (
            <div className="flex items-center">
              {
                // aria-disabled, not disabled: the button keeps keyboard focus while it refreshes.
                <IconButton
                  label="Refresh"
                  icon={RefreshCw}
                  aria-busy={busy}
                  aria-disabled={busy}
                  className={busy ? "[&>svg]:animate-spin" : undefined}
                  onClick={() => void refresh()}
                />
              }
              <IconButton label="Devices" icon={Smartphone} asChild>
                <Link to="/devices" />
              </IconButton>
              {review && (
                <>
                  <IconButton
                    label="Copy link"
                    icon={LinkIcon}
                    className="any-pointer-coarse:size-(--touch-min)"
                    disabled={!review.linksReady}
                    onClick={() => void copyPageLink()}
                  />
                  <ViewMenu />
                </>
              )}
              <IconButton label="Settings" icon={Settings} asChild>
                <Link to="/settings" />
              </IconButton>
            </div>
          )}
        </header>
      )}
      <div role="status">
        {update.state === "reload-needed" && (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line-1 bg-sunken py-1.5 pr-2 pl-4 text-13 text-fg-2">
            <p>recense was updated in another window. Reload to keep working.</p>
            <Button size="sm" icon={RotateCw} onClick={() => gate.request("reload")}>
              Reload
            </Button>
          </div>
        )}
      </div>
      <UpdateGateContext.Provider value={gate.request}>
        <MoreMenuItems value={setDiffItems}>
          <ReviewFrameContext.Provider value={reviewFrame}>
            <PublicOrigin value={review?.linksReady ? getPublicOrigin : null}>{children}</PublicOrigin>
          </ReviewFrameContext.Provider>
        </MoreMenuItems>
      </UpdateGateContext.Provider>
      {gate.dialog}
    </div>
  );
}
