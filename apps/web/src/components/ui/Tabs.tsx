import { type ReactNode, useId, useRef } from "react";
import { Icon, type IconComponent } from "./Icon.tsx";
import { Tooltip } from "./Tooltip.tsx";
import { cn, selectionIndex } from "./utils.ts";

export interface TabItem {
  id: string;
  label: string;
  icon?: IconComponent;
  count?: number | string;
  countLabel?: string;
  afterCount?: ReactNode;
  tooltip?: string;
  kbd?: string;
  "aria-keyshortcuts"?: string;
  accent?: boolean;
  hidden?: boolean;
  "aria-controls"?: string;
}
export interface TabsProps {
  items: TabItem[];
  value: string;
  onChange?: (id: string) => void;
  label: string;
  className?: string;
  idBase?: string;
}

function TabCount({ count, countLabel, accent, tooltip }: TabItem) {
  if (count == null || count === 0) return null;
  return (
    <>
      <Tooltip content={tooltip ? undefined : countLabel}>
        <span
          aria-hidden={countLabel ? true : undefined}
          className={cn(
            "inline-grid h-[18px] min-w-[18px] place-items-center rounded-[9px] bg-active px-[5px] font-sans text-[10.5px] leading-none font-semibold text-fg-2 tabular-nums",
            accent && "bg-accent text-accent-fg",
          )}
        >
          {count}
        </span>
      </Tooltip>
      {countLabel && <span className="sr-only"> {countLabel}</span>}
    </>
  );
}

export function Tabs({ items, value, onChange, label, className, idBase }: TabsProps) {
  const generatedId = useId();
  const id = idBase ?? generatedId;
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const visible = items.filter((item) => !item.hidden);
  const tabValue = visible.some((item) => item.id === value) ? value : visible[0]?.id;
  return (
    <div
      role="tablist"
      aria-label={label}
      className={cn(
        "flex items-stretch gap-0.5 overflow-x-auto border-b border-line-1 px-2 [scrollbar-width:none]",
        className,
      )}
    >
      {visible.map((item, index) => {
        const content = item.tooltip && item.countLabel ? `${item.tooltip}. ${item.countLabel}` : item.tooltip;
        return (
          <Tooltip key={item.id} content={content} kbd={item.kbd}>
            <button
              ref={(node) => {
                if (node) buttons.current.set(item.id, node);
                else buttons.current.delete(item.id);
              }}
              type="button"
              role="tab"
              id={`${id}-tab-${item.id}`}
              aria-selected={item.id === value}
              aria-controls={item["aria-controls"]}
              aria-keyshortcuts={item["aria-keyshortcuts"]}
              tabIndex={item.id === tabValue ? 0 : -1}
              onClick={() => onChange?.(item.id)}
              onKeyDown={(event) => {
                const next = selectionIndex(event.key, index, visible.length);
                if (next === undefined) return;
                event.preventDefault();
                const selected = visible[next];
                if (selected) {
                  buttons.current.get(selected.id)?.focus();
                  onChange?.(selected.id);
                }
              }}
              className="relative inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap border-0 bg-transparent px-2.5 font-sans text-13 font-medium leading-(--lh-snug) text-fg-3 [-webkit-tap-highlight-color:transparent] hover:text-fg-1 focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--focus-color)] aria-selected:text-fg-1 aria-selected:after:absolute aria-selected:after:right-2 aria-selected:after:-bottom-px aria-selected:after:left-2 aria-selected:after:h-0.5 aria-selected:after:rounded-t-[2px] aria-selected:after:bg-fg-1 aria-selected:after:content-['']"
            >
              {item.icon && <Icon icon={item.icon} />}
              {item.label}
              <TabCount {...item} />
              {item.afterCount}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
