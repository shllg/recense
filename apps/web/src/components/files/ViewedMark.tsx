import type { FileView } from "@recense/contract";
import { Check } from "lucide-react";
import { use, useRef, useState } from "react";
import { useReadOnlyReview } from "../../lib/read-only-review.ts";
import { TopicProgress } from "../../lib/topic-folds.ts";
import { Icon } from "../ui/Icon.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";

export interface ViewedShortcut {
  kbd?: string;
  "aria-keyshortcuts"?: string;
  currentMark: () => HTMLButtonElement | null;
}

export function ViewedMark({
  state,
  viewedOn,
  label,
  showLabel = false,
  className = "em-viewed-mark",
  shortcut,
  disabled,
  onToggle,
}: {
  state?: FileView["viewed"];
  viewedOn?: number;
  label: string;
  showLabel?: boolean;
  className?: string;
  shortcut?: ViewedShortcut;
  disabled?: boolean;
  onToggle: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [isTarget, setIsTarget] = useState(false);
  const readOnly = useReadOnlyReview();
  const viewed = state === "viewed",
    stale = state === "stale";
  const staleLabel = `Viewed in revision ${viewedOn ?? "unknown"}; this revision differs. Mark ${label} as viewed`;
  return (
    <Tooltip
      content={stale ? staleLabel : viewed ? "Viewed. Click to unmark" : "Mark as viewed"}
      kbd={isTarget ? shortcut?.kbd : undefined}
      onOpenChange={(open) =>
        setIsTarget(open && button.current !== null && shortcut?.currentMark() === button.current)
      }
    >
      <button
        ref={button}
        type="button"
        aria-keyshortcuts={readOnly || disabled ? undefined : shortcut?.["aria-keyshortcuts"]}
        className={className}
        aria-pressed={viewed}
        aria-label={stale ? staleLabel : `${viewed ? "Unmark" : "Mark"} ${label} as viewed`}
        data-stale={stale || undefined}
        disabled={disabled || readOnly}
        onClick={readOnly ? undefined : onToggle}
      >
        {stale ? <span className="em-viewed-mark__stale">changed</span> : null}
        <span className="em-viewed-mark__box" aria-hidden="true">
          {viewed ? <Icon icon={Check} size={11} /> : null}
        </span>
        {showLabel ? <span className="em-viewed-mark__label">Viewed</span> : null}
      </button>
    </Tooltip>
  );
}

export function TopicViewedMark({ slug, title, showLabel }: { slug: string; title: string; showLabel?: boolean }) {
  const progress = use(TopicProgress);
  const mark = progress?.marks.get(slug);
  return (
    <ViewedMark
      label={`topic ${title}`}
      showLabel={showLabel}
      className="em-viewed-mark em-viewed-mark--topic"
      state={mark?.viewed}
      viewedOn={mark?.viewedOn}
      disabled={!progress}
      onToggle={() => progress?.toggle(slug, mark?.viewed !== "viewed")}
    />
  );
}
