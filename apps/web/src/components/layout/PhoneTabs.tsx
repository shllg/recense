import { Link } from "@tanstack/react-router";
import { keepItemsOrigin } from "../../lib/item-query-url.ts";
import { leaveReviewSpot } from "../../lib/review-link.ts";
import { Icon } from "../ui/Icon.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { cn } from "../ui/utils.ts";
import { type ReviewTabsProps, reviewTabItems } from "./ReviewTabs.tsx";

export function PhoneTabs(props: ReviewTabsProps) {
  const { id, idBase, search } = props;
  return (
    <nav
      aria-label="Review tabs"
      className={cn(
        "grid shrink-0 grid-flow-col border-t border-line-1 bg-surface pb-[env(safe-area-inset-bottom)]",
        props.openQuestions === undefined ? "auto-cols-fr" : "auto-cols-[minmax(var(--touch-min),auto)]",
      )}
    >
      {reviewTabItems(props).map((tab) => (
        <Link
          key={tab.id}
          id={`${idBase}-tab-${tab.id}`}
          state={keepItemsOrigin}
          to="/r/$reviewId"
          params={{ reviewId: id }}
          search={{ ...leaveReviewSpot(search), tab: tab.id, thread: undefined }}
          hash=""
          aria-current={tab.id === search.tab ? "page" : undefined}
          className={cn(
            "relative flex h-(--tab-touch) items-center justify-center text-11 font-medium leading-none no-underline hover:text-fg-1",
            tab.id === search.tab
              ? "text-fg-1 before:absolute before:-top-px before:right-[28%] before:left-[28%] before:h-0.5 before:rounded-b-[2px] before:bg-fg-1 before:content-['']"
              : "text-fg-3",
          )}
        >
          <span className="relative flex w-full flex-col items-center gap-[3px]">
            <span className="order-last">{tab.label}</span>
            {tab.countLabel && <span className="sr-only"> {tab.countLabel}</span>}
            {tab.count || tab.afterCount ? (
              <span className="em-tab-counts flex w-full items-start justify-center">
                {/* Icon and count centre as one group, so the count sits beside the icon, never over it. */}
                <Icon icon={tab.icon} size={18} />
                {tab.count && (
                  <Tooltip content={tab.countLabel}>
                    <span
                      aria-hidden="true"
                      className={cn(
                        "-mt-1.5 ml-0.5 inline-grid h-[15px] min-w-[15px] shrink-0 place-items-center rounded-full px-1 text-[9.5px] font-semibold leading-none whitespace-nowrap tabular-nums [word-spacing:-0.2em]",
                        tab.accent ? "bg-accent text-accent-fg" : "bg-active text-fg-2",
                      )}
                    >
                      {tab.count}
                    </span>
                  </Tooltip>
                )}
                {tab.afterCount}
              </span>
            ) : (
              <Icon icon={tab.icon} size={18} />
            )}
          </span>
        </Link>
      ))}
    </nav>
  );
}
