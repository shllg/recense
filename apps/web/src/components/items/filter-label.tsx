import { choiceText, type LabelPart } from "../../lib/item-filters.ts";
import { ChoiceName } from "./ChoiceName.tsx";

export function describeLabel(parts: LabelPart[], compact = false) {
  return {
    text: parts.map((part) => (typeof part === "string" ? part : choiceText(part.value, part.key))).join(""),
    content: parts.map((part, index) => {
      if (typeof part === "string") return part;
      // biome-ignore lint/suspicious/noArrayIndexKey: Names may repeat in a composed label.
      return <ChoiceName key={index} name={part.value} choiceKey={part.key} compact={compact} />;
    }),
  };
}
