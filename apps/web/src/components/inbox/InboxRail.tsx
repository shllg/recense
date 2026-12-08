import type { InboxItem } from "@recense/contract";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { List, PanelLeftOpen } from "lucide-react";
import type { Ref } from "react";
import { inboxQuery, serverNow } from "../../api/queries.ts";
import { adjacentInboxItem, inboxSections, inboxSequence } from "../../lib/inbox-list.ts";
import { useInboxView, useSavedInboxItems } from "../../lib/inbox-view.tsx";
import { jumpBadge, jumpCommands, shortcutHint } from "../../lib/shortcuts.ts";
import { useJumpShortcuts, useShortcut, useShortcutKeys } from "../../lib/use-shortcut.tsx";
import { OriginBadge } from "../status/OriginBadge.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { cn } from "../ui/utils.ts";
import { doneDimmed, looksDone, needsAttention } from "./ReviewRow.tsx";
import { RowMenuProvider, useRowMenuTrigger } from "./RowMenu.tsx";

export function InboxRail({ onShow, showRef }: { onShow: () => void; showRef?: Ref<HTMLButtonElement> }) {
  const { view, viewKey, matches, search } = useInboxView();
  const query = useQuery({ ...inboxQuery(), enabled: !!view?.builtIn });
  const navigate = useNavigate();
  const keys = useShortcutKeys();
  const saved = useSavedInboxItems(view, search.data);
  const sections = view?.builtIn
    ? inboxSections(query.data?.items ?? [], serverNow(query.data), {
        matches,
        groups: query.data?.groups,
      })
    : [];
  const rows = !view?.builtIn
    ? saved.rows.filter((row) => !row.movedTo)
    : inboxSequence(sections.map((section) => ({ ...section, expanded: true })));
  const { reviewId } = useParams({ strict: false });
  const openRow = (item: InboxItem | undefined) => {
    if (!item) return false;
    void navigate({ to: "/r/$reviewId", params: { reviewId: item.id }, search: { rev: item.newestRevision } });
    return true;
  };
  useShortcut("inbox.next", () => openRow(adjacentInboxItem(rows, reviewId, 1)));
  useShortcut("inbox.previous", () => openRow(adjacentInboxItem(rows, reviewId, -1)));
  useJumpShortcuts((index) => openRow(rows[index]));
  return (
    <aside
      aria-label="Inbox"
      data-row-menu-surface
      className="flex w-(--inbox-w-collapsed) shrink-0 flex-col items-center gap-2 border-r border-line-1 bg-app py-2"
    >
      <IconButton ref={showRef} label="Show inbox" icon={PanelLeftOpen} onClick={onShow} />
      <IconButton asChild label="Open items" icon={List} className="any-pointer-coarse:size-(--touch-min)">
        <Link to="/items" search={{ items: viewKey, search: search.data }} />
      </IconButton>
      <div className="relative min-h-0 w-full flex-1 overflow-y-auto">
        <RowMenuProvider items={rows}>
          <ul className="flex flex-col items-center gap-0.5">
            {rows.map((review, index) => {
              const command = jumpCommands[index];
              const key = command ? keys[command] : null;
              return <RailRow key={review.id} review={review} binding={key} />;
            })}
          </ul>
        </RowMenuProvider>
      </div>
    </aside>
  );
}

function RailRow({ review, binding: key }: { review: InboxItem; binding: string | null }) {
  const menuTrigger = useRowMenuTrigger(review, { side: "right" });
  const badge = jumpBadge(key);
  const hint = shortcutHint(key);
  return (
    <li>
      <Tooltip content={review.title} kbd={hint.kbd}>
        <Link
          {...menuTrigger}
          data-row-menu={review.id}
          aria-keyshortcuts={hint["aria-keyshortcuts"]}
          to="/r/$reviewId"
          params={{ reviewId: review.id }}
          search={{ rev: review.newestRevision }}
          aria-label={`${needsAttention(review) ? "Needs you: " : ""}${review.title}`}
          activeOptions={{ includeSearch: false }}
          activeProps={{ "aria-current": "page" }}
          className={cn(
            "relative grid h-8 w-9 place-items-center rounded-[6px] no-underline hover:bg-hover aria-[current=page]:bg-selected [&>span[role=img]]:size-[0.625rem]",
            looksDone(review) && doneDimmed,
          )}
        >
          {badge && (
            <span
              aria-hidden="true"
              data-jump-number
              className="absolute top-1/2 left-0.5 -translate-y-1/2 font-mono text-[10px] font-medium leading-none text-fg-3 tabular-nums"
            >
              {badge}
            </span>
          )}
          <OriginBadge origin={review.origin} dot />
          {needsAttention(review) && (
            <span
              aria-hidden="true"
              className="absolute top-1.5 right-[7px] size-[0.375rem] rounded-full bg-needs-you"
            />
          )}
        </Link>
      </Tooltip>
    </li>
  );
}
