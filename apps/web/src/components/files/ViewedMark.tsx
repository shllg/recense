import type { FileView } from "@recense/contract";
import { Check } from "lucide-react";
import { use, useSyncExternalStore } from "react";
import { useReadOnlyReview } from "../../lib/read-only-review.ts";
import { TopicProgress } from "../../lib/topic-folds.ts";
import type { ViewedShortcut } from "../../lib/viewed-shortcut.ts";
import { Icon } from "../ui/Icon.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";

const noSubscription = () => () => {};

export function ViewedMark({
  state,
  viewedOn,
  label,
  showLabel = false,
  className = "em-viewed-mark",
  fileId,
  shortcut,
  disabled,
  onToggle,
}: {
  state?: FileView["viewed"];
  viewedOn?: number;
  label: string;
  showLabel?: boolean;
  className?: string;
  fileId?: string;
  shortcut?: ViewedShortcut;
  disabled?: boolean;
  onToggle: () => void;
}) {
  const readOnly = useReadOnlyReview();
  const isTarget = useSyncExternalStore(
    shortcut?.target.subscribe ?? noSubscription,
    () => !!(fileId && !readOnly && !disabled && shortcut?.target.isTarget(fileId)),
  );
  const viewed = state === "viewed",
    stale = state === "stale";
  const staleLabel = `Viewed in revision ${viewedOn ?? "unknown"}; this revision differs. Mark ${label} as viewed`;
  return (
    <Tooltip
      content={stale ? staleLabel : viewed ? "Viewed. Click to unmark" : "Mark as viewed"}
      kbd={isTarget ? shortcut?.kbd : undefined}
    >
      <button
        data-viewed-file={fileId}
        type="button"
        aria-keyshortcuts={isTarget ? shortcut?.["aria-keyshortcuts"] : undefined}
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
