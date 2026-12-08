import type { LabelPart } from "../../lib/item-filters.ts";

export function describeLabel(parts: LabelPart[]) {
  return {
    text: parts.map((part) => (typeof part === "string" ? part : part.value)).join(""),
    content: parts.map((part, index) => {
      if (typeof part === "string") return part;
      // biome-ignore lint/suspicious/noArrayIndexKey: Names may repeat in a composed label.
      return <bdi key={index}>{part.value}</bdi>;
    }),
  };
}
