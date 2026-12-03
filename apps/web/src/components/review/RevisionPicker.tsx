import type { ReviewView } from "@recense/contract";
import { ChevronDown } from "lucide-react";
import { plural } from "../../lib/count.ts";
import { relativeTime } from "../../lib/time.ts";
import { Button } from "../ui/Button.tsx";
import { Menu } from "../ui/Menu.tsx";
import { cn } from "../ui/utils.ts";

const activityChip =
  "inline-flex h-[1rem] shrink-0 items-center whitespace-nowrap rounded-xs px-[5px] text-11 font-medium leading-none";

export function RevisionPicker({
  review,
  seq,
  onChange,
  compact = false,
}: {
  review: ReviewView;
  seq: number;
  onChange: (seq: number) => void;
  /** Phone: the button shows only the numbers, and never shrinks or wraps. */
  compact?: boolean;
}) {
  const latest = review.newestRevision;
  const older = seq < latest;
  const now = Date.now();
  return (
    <Menu
      label={older ? `Revision ${seq}, ${latest} is newer` : `Revision ${seq} of ${latest}`}
      align="left"
      trigger={
        <Button
          size="sm"
          iconRight={ChevronDown}
          className={cn("gap-1.5 pr-1.5 leading-none shadow-none", compact && "shrink-0 whitespace-nowrap")}
        >
          {compact ? (
            older ? (
              <span className="font-semibold text-warning-fg">
                {seq} of {latest}
              </span>
            ) : (
              <>
                <span className="font-mono text-12 font-semibold">{seq}</span>{" "}
                <span className="text-fg-3">of {latest}</span>
              </>
            )
          ) : (
            <>
              Revision <span className="font-mono text-12 font-semibold">{seq}</span>
              {older ? (
                <span className="font-semibold text-warning-fg">· {latest} is newer</span>
              ) : (
                <span className="text-fg-3">of {latest}</span>
              )}
            </>
          )}
        </Button>
      }
      items={[
        {
          radioGroup: {
            value: String(seq),
            onValueChange: (value) => onChange(Number(value)),
            items: [...review.revisions]
              .sort((a, b) => b.seq - a.seq)
              .map((revision) => ({
                value: String(revision.seq),
                label: (
                  <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                    <span>Revision {revision.seq}</span>
                    {revision.seq === latest && (
                      <span className="inline-flex h-[1rem] shrink-0 items-center rounded-xs bg-active px-[5px] text-[9.5px] font-semibold leading-none tracking-[.04em] text-fg-2 uppercase">
                        Latest
                      </span>
                    )}
                    {(revision.sentComments > 0 || revision.sends > 0) && (
                      <span className={cn(activityChip, "bg-active text-fg-2")}>
                        <span aria-hidden="true">
                          {revision.sentComments > 0 ? `Sent ${revision.sentComments}` : "Sent"}
                        </span>
                        <span className="sr-only">
                          {revision.sentComments > 0
                            ? `${revision.sentComments} ${plural(revision.sentComments, "comment")} sent`
                            : "Sent without comments"}
                        </span>
                      </span>
                    )}
                    {revision.approval && (
                      <span
                        className={cn(
                          activityChip,
                          revision.approval === "approved"
                            ? "bg-state-approved-bg text-state-approved-fg"
                            : "bg-active text-fg-3",
                        )}
                      >
                        {revision.approval === "approved" ? "Approved" : "Approved · not delivered"}
                      </span>
                    )}
                  </span>
                ),
                hint: relativeTime(revision.createdAt, now),
              })),
          },
        },
      ]}
    />
  );
}
