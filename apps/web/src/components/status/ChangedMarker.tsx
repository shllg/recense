import { History } from "lucide-react";
import type { ChangeLevel } from "../../lib/layout-store.ts";
import { Icon } from "../ui/Icon.tsx";
import { cn, focusRing } from "../ui/utils.ts";

export type ChangeRequest = { count: number; show: () => void };

export function ChangedMarker({
  revision,
  label,
  className,
  request,
  level = "full",
}: {
  revision: number;
  label?: string;
  className?: string;
  request?: ChangeRequest;
  level?: ChangeLevel;
}) {
  if (level === "off") return null;
  const marker = (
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
  if (!request) return marker;
  const which = request.count === 1 ? "the comment" : `the first of ${request.count} comments`;
  return (
    <button
      type="button"
      // The pseudo-element gives a touch screen a 40 px target around the small label. It reaches
      // mostly upwards, so it barely covers the changed text below.
      className={cn(
        "relative inline-flex cursor-pointer rounded-sm hover:underline",
        "[@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:inset-x-0",
        "[@media(pointer:coarse)]:after:-bottom-1.5 [@media(pointer:coarse)]:after:h-(--touch-min)",
        focusRing,
      )}
      aria-label={`Changed in revision ${revision}. Show ${which} that asked for this change`}
      onClick={(event) => {
        // Safari does not focus a pressed button, and the view returns focus to its opener.
        event.currentTarget.focus({ preventScroll: true });
        request.show();
      }}
    >
      {marker}
    </button>
  );
}
