import { type OpinionCount, opinionLabel } from "../../lib/contributors.ts";

export function ContributorCount({ opinions }: { opinions?: OpinionCount }) {
  if (!opinions) return null;
  const label = opinionLabel(opinions);
  return (
    <span className="em-contributor-count" title={label}>
      <span aria-hidden="true">+{opinions.count}</span>
      <span className="sr-only"> {label}</span>
    </span>
  );
}
