import type { ItemTab } from "@recense/contract";
import { useNavigate } from "@tanstack/react-router";
import { FileDiff, Files, FileText, ListChecks, MessageCircleQuestion, MessageSquare } from "lucide-react";
import { plural } from "../../lib/count.ts";
import { keepItemsOrigin } from "../../lib/item-query-url.ts";
import { usePaneMode } from "../../lib/layout.ts";
import { leaveReviewSpot } from "../../lib/review-link.ts";
import { useShortcut, useShortcutHints } from "../../lib/use-shortcut.tsx";
import type { ReviewSearch } from "../../router.tsx";
import { ContributorCount } from "../status/ContributorCount.tsx";
import { formatThreadCounts, type ThreadCounts } from "../status/ThreadStateBadge.tsx";
import type { IconComponent } from "../ui/Icon.tsx";
import { type TabItem, Tabs } from "../ui/Tabs.tsx";
import { cn } from "../ui/utils.ts";

export interface ReviewTabsProps {
  id: string;
  idBase: string;
  search: ReviewSearch;
  ask?: boolean;
  openQuestions?: number;
  hasDocs: boolean;
  hasWriteup: boolean;
  hasDiff: boolean;
  threadCounts?: ThreadCounts;
  filesCount?: number;
  viewedCount?: number;
}

export function reviewTabItems({
  ask,
  hasDocs,
  hasWriteup,
  hasDiff,
  openQuestions,
  threadCounts,
  filesCount = 0,
  viewedCount = 0,
}: ReviewTabsProps) {
  const count = threadCounts && threadCounts.all > 0 ? formatThreadCounts(threadCounts) : undefined;
  const items: (TabItem & { id: ItemTab; icon: IconComponent })[] = [
    {
      id: "writeup",
      tooltip: ask ? "Show questions" : "Show the writeup",
      icon: ask ? MessageCircleQuestion : FileText,
      label: ask ? "Questions" : "Writeup",
      hidden: !hasWriteup,
    },
    {
      id: "files",
      tooltip: "Show the changed files",
      icon: ListChecks,
      label: `Files ${viewedCount}/${filesCount}`,
      hidden: !filesCount,
    },
    { id: "docs", tooltip: "Show the docs", icon: Files, label: "Docs", hidden: !hasDocs },
    {
      id: "questions",
      tooltip: "Show questions",
      icon: MessageCircleQuestion,
      label: "Questions",
      hidden: openQuestions === undefined,
      count: openQuestions || undefined,
      countLabel: openQuestions ? `${openQuestions} open ${plural(openQuestions, "question")}` : undefined,
      accent: true,
    },
    {
      id: "comments",
      tooltip: "Show the comments",
      icon: MessageSquare,
      label: "Comments",
      count: count?.text,
      countLabel: count?.description,
      afterCount: threadCounts?.opinions && <ContributorCount opinions={threadCounts.opinions} />,
      accent: !!threadCounts && threadCounts.unsent > 0,
    },
    { id: "diff", tooltip: "Show the diff", icon: FileDiff, label: "Diff", hidden: !hasDiff },
  ];
  return items.filter((item) => !item.hidden);
}

function useTabShortcut(
  command: ItemTab,
  tabId: (name: string) => ItemTab | undefined,
  changeTab: (tab: string) => boolean,
  tab = command,
) {
  useShortcut(`tab.${command}`, () => changeTab(tab), { enabled: !!tabId(tab) });
}

export function ReviewTabs(
  props: ReviewTabsProps & {
    docsCount: number;
    toolbarSlot?: (element: HTMLDivElement | null) => void;
    depthSlot?: (element: HTMLDivElement | null) => void;
  },
) {
  const { id, idBase, search, docsCount, toolbarSlot, depthSlot } = props;
  const hint = useShortcutHints();
  const navigate = useNavigate();
  const items = reviewTabItems({ ...props, hasDiff: usePaneMode() === "tabs" && props.hasDiff });
  const tabId = (name: string) => items.find((item) => item.id === name)?.id;
  const { tab } = search;
  const active = tab === "diff" || tab === "files" ? tabId(tab) : tab;
  const value = active ?? tabId("writeup") ?? tabId("docs") ?? "comments";
  // With a Questions tab the tabs and the depth marker wrap rather than push a tab or its count out of view.
  const questions = tabId("questions");
  const changeTab = (name: string) => {
    const tab = tabId(name);
    if (!tab) return false;
    void navigate({
      state: keepItemsOrigin,
      to: "/r/$reviewId",
      params: { reviewId: id },
      search: { ...leaveReviewSpot(search), tab, thread: undefined },
      hash: "",
    });
    return true;
  };
  useTabShortcut("writeup", tabId, changeTab);
  useTabShortcut("files", tabId, changeTab);
  useTabShortcut("docs", tabId, changeTab);
  useTabShortcut("questions", tabId, changeTab, props.ask ? "writeup" : "questions");
  useTabShortcut("comments", tabId, changeTab);
  useTabShortcut("diff", tabId, changeTab);
  return (
    <div
      className={cn(
        "em-review-tabs sticky top-0 z-(--z-sticky) flex shrink-0 items-stretch bg-surface",
        value === "writeup" && depthSlot && !questions ? "flex-nowrap" : "flex-wrap",
      )}
    >
      <Tabs
        idBase={idBase}
        label="Reading tabs"
        className={cn("min-w-0 flex-[999_1_auto]", questions && "flex-wrap")}
        value={value}
        items={items.map((item) => ({
          ...item,
          ...hint(`tab.${item.id}`),
          icon: item.icon === MessageCircleQuestion ? item.icon : undefined,
          count: item.id === "docs" ? docsCount : item.count,
          "aria-controls": `${idBase}-${item.id === "diff" ? "diff" : "reading"}-panel`,
        }))}
        onChange={changeTab}
      />
      {value === "diff" && toolbarSlot && <div ref={toolbarSlot} className="em-tab-tools" />}
      {value === "writeup" && depthSlot && (
        <div ref={depthSlot} className={cn("em-depth-slot", questions && "min-h-10 grow justify-end")} />
      )}
    </div>
  );
}
