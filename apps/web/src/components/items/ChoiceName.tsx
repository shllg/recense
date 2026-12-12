export function ChoiceName({ name, repoKey, compact = false }: { name: string; repoKey?: string; compact?: boolean }) {
  if (!repoKey) return <bdi className={compact ? "min-w-0 truncate" : "wrap-anywhere whitespace-normal"}>{name}</bdi>;
  return (
    <span
      className={
        compact
          ? "inline-flex min-w-0 max-w-full items-baseline gap-1 overflow-hidden align-bottom whitespace-nowrap"
          : "min-w-0 wrap-anywhere whitespace-normal"
      }
    >
      <bdi className={compact ? "min-w-0 truncate" : undefined}>{name}</bdi>
      <span className="sr-only">, key</span>{" "}
      <span dir="ltr" translate="no" className="shrink-0 font-mono text-fg-3">
        {repoKey}
      </span>
    </span>
  );
}
