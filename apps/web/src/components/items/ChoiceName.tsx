export function ChoiceName({
  name,
  choiceKey,
  compact = false,
}: {
  name: string;
  choiceKey?: string;
  compact?: boolean;
}) {
  if (!choiceKey) return <bdi className={compact ? "min-w-0 truncate" : "wrap-anywhere whitespace-normal"}>{name}</bdi>;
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
        {choiceKey}
      </span>
    </span>
  );
}
