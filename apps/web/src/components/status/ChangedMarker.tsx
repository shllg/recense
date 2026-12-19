import { History } from "lucide-react";
import type { ChangeLevel } from "../../lib/layout-store.ts";
import { Icon } from "../ui/Icon.tsx";
import { cn } from "../ui/utils.ts";

export function ChangedMarker({
  revision,
  label,
  className,
  level = "full",
}: {
  revision: number;
  label?: string;
  className?: string;
  level?: ChangeLevel;
}) {
  if (level === "off") return null;
  return (
    <span
      className={cn(
        "inline-flex items-center text-changed-fg",
        level === "full" &&
          "h-[1.25rem] gap-[5px] whitespace-nowrap rounded-sm bg-changed-bg pr-[7px] pl-1.5 font-mono text-[11.5px] font-medium leading-none",
        className,
      )}
    >
      <Icon icon={History} size={11} />
      {level === "full" && <span aria-hidden="true">{label ?? `Changed in rev ${revision}`}</span>}
      <span className="sr-only">{label ?? `Changed in revision ${revision}`}</span>
    </span>
  );
}
