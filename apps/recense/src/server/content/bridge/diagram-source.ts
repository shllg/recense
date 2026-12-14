import type { ThemeBase } from "@recense/contract";
import { rangeCall, styleCall, styleOf } from "./dom.ts";
export type Diagram = {
  pre: Node;
  source: string;
  mode: ThemeBase;
  host?: HTMLElement;
  img?: HTMLElement;
  display?: string;
  priority?: string;
  sourceShown?: boolean;
};
export const diagrams: Diagram[] = [];
export function diagramSourceShown(diagram: Diagram, ranges: Iterable<Range>) {
  return !diagram.host || Array.from(ranges).some((range) => rangeCall("intersectsNode", range, diagram.pre));
}
export function updateDiagramSource(diagram: Diagram, ranges: Iterable<Range>) {
  const style = styleOf(diagram.pre);
  const shown = diagramSourceShown(diagram, ranges);
  if (!shown) styleCall("setProperty", style, "display", "none", "important");
  else if (diagram.display) styleCall("setProperty", style, "display", diagram.display, diagram.priority);
  else styleCall("removeProperty", style, "display");
  diagram.sourceShown = shown;
}
