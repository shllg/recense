import { MessageSquare } from "lucide-react";
import { type OpinionCount, opinionLabel } from "../../lib/contributors.ts";
import { Icon } from "../ui/Icon.tsx";

export function ContributorCount({ opinions }: { opinions?: OpinionCount }) {
  if (!opinions) return null;
  const label = opinionLabel(opinions);
  return (
    <span className="em-contributor-count" title={label}>
      <Icon icon={MessageSquare} size={14} className="em-contributor-count__mark" />
      <span aria-hidden="true">+{opinions.count}</span>
      <span className="sr-only"> {label}</span>
    </span>
  );
}
