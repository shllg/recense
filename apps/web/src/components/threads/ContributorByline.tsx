import type { Contributor } from "@recense/contract";

export function ContributorByline({ contributor: { name, label } }: { contributor: Contributor }) {
  return (
    <span className="min-w-0 wrap-anywhere">
      <bdi>{name}</bdi>{" "}
      <span className="font-normal text-fg-3">
        calls itself “<bdi>{label}</bdi>”
      </span>
    </span>
  );
}
