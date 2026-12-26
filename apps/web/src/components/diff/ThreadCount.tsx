import { MessageSquare } from "lucide-react";
import type { ThreadCounts } from "../../lib/contributors.ts";
import { plural } from "../../lib/count.ts";
import { ContributorCount } from "../status/ContributorCount.tsx";
import { Icon } from "../ui/Icon.tsx";

export function ThreadCount({ counts }: { counts?: ThreadCounts }) {
  if (!counts) return null;
  const { all: count, opinions } = counts;
  return (
    <>
      {count > 0 ? (
        <span className="inline-flex shrink-0 items-center gap-1" title={`${count} ${plural(count, "thread")}`}>
          <Icon icon={MessageSquare} size={12} />
          <span aria-hidden="true">{count}</span>
          <span className="sr-only">
            {count} {plural(count, "thread")}
          </span>
        </span>
      ) : null}
      <ContributorCount opinions={opinions} />
    </>
  );
}
