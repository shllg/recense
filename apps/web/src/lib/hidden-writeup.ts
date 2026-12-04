import { hidesWriteupBlock, type Placement, type Target } from "@recense/contract";

export { HIDDEN_WRITEUP_SECTIONS, hidesWriteupBlock } from "@recense/contract";

export { HIDDEN_COMMENTS_GROUP } from "../../../../packages/core/src/writeup-order.ts";

export function hidesThreadQuote(target: Target, placement?: Placement): boolean {
  return (
    (target.kind === "writeup-span" && hidesWriteupBlock(target.blockId)) ||
    (placement?.status === "placed" &&
      placement.location.kind === "writeup-span" &&
      hidesWriteupBlock(placement.location.blockId))
  );
}
