export function ChoiceName({ name, repoKey, className }: { name: string; repoKey?: string; className?: string }) {
  if (!repoKey) return <bdi className={className}>{name}</bdi>;
  return (
    <span className="min-w-0 max-w-full wrap-anywhere whitespace-normal">
      <bdi className="inline-block max-w-full truncate align-bottom">{name}</bdi>{" "}
      <span dir="ltr" translate="no" className="font-mono text-fg-3">
        {repoKey}
      </span>
    </span>
  );
}
