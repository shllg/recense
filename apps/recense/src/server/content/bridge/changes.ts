import { FRAME_LIMITS } from "@recense/contract/rules";
import { diagrams } from "./diagram-source.ts";
import { createElement, dom, elementCall, integer, nodeValue, styleCall, styleOf, write } from "./dom.ts";
import { parts } from "./headings.ts";
import { holdPosition } from "./position.ts";

type Mark = { index: number; revision: number };
let keptMarks: Mark[] = [];
let marked: { target: Node; value: string; priority: string }[] = [];
let changeLabels: HTMLElement[] = [];
let themeMode = "light";
export function applyChanged() {
  for (const { target, value, priority } of marked) {
    const style = styleOf(target);
    if (value) styleCall("setProperty", style, "box-shadow", value, priority);
    else styleCall("removeProperty", style, "box-shadow");
  }
  for (const host of changeLabels) {
    const parent = nodeValue("parentNode", host);
    if (parent) dom(window.Node.prototype, "removeChild", parent, host);
  }
  marked = [];
  changeLabels = [];
  const [line, background, color] =
    themeMode === "dark" ? ["#a78bfa", "rgba(139, 92, 246, 0.16)", "#c4b5fd"] : ["#8b5cf6", "#f5f3ff", "#6d28d9"];
  let previous: Mark | undefined;
  for (const mark of keptMarks) {
    const element = parts[mark.index] as Node;
    const diagram = diagrams.find((diagram) => diagram.pre === element);
    const target = diagram?.host || element;
    const targetStyle = styleOf(target);
    marked.push({
      target,
      value: styleCall("getPropertyValue", targetStyle, "box-shadow"),
      priority: styleCall("getPropertyPriority", targetStyle, "box-shadow"),
    });
    styleCall("setProperty", targetStyle, "box-shadow", `-3px 0 0 0 ${line}`, "important");
    const continues = previous && previous.index === mark.index - 1 && previous.revision === mark.revision;
    previous = mark;
    if (continues) continue;
    const host = createElement("div");
    const hostStyle = styleOf(host);
    for (const [name, value] of [
      ["all", "initial"],
      ["display", "block"],
      ["margin", "0 0 6px"],
    ] as const)
      styleCall("setProperty", hostStyle, name, value, "important");
    const shadow = elementCall("attachShadow", host, { mode: "closed" });
    const label = createElement("span");
    write(window.Element.prototype, "textContent", label, `Changed in rev ${mark.revision}`);
    const style = styleOf(label);
    for (const [name, value] of [
      ["display", "inline-block"],
      ["font", "500 11.5px/20px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"],
      ["padding", "0 7px 0 6px"],
      ["border-radius", "2px"],
      ["background", background],
      ["color", color],
      ["white-space", "nowrap"],
      ["user-select", "none"],
      ["text-align", "left"],
      ["letter-spacing", "normal"],
      ["text-transform", "none"],
    ] as const)
      styleCall("setProperty", style, name, value, "important");
    dom(window.Node.prototype, "appendChild", shadow, label);
    if (diagram?.host)
      dom(window.Node.prototype, "insertBefore", nodeValue("parentNode", target) as Node, host, target);
    else dom(window.Node.prototype, "insertBefore", target, host, nodeValue("firstChild", target));
    changeLabels.push(host);
  }
}
export function changed(data: Record<string, unknown>) {
  const keys = Reflect.ownKeys(data);
  if (
    keys.length !== 3 ||
    keys.some((key) => !(["type", "parts", "marks"] as PropertyKey[]).includes(key)) ||
    !integer(data.parts) ||
    data.parts < 0 ||
    data.parts > FRAME_LIMITS.htmlPartsPerDoc ||
    !Array.isArray(data.marks) ||
    data.marks.length > data.parts
  )
    return;
  let previous = -1;
  for (const mark of data.marks as Partial<Mark>[]) {
    if (!mark || typeof mark !== "object" || Array.isArray(mark)) return;
    const prototype = Object.getPrototypeOf(mark);
    if (prototype !== null && prototype !== Object.prototype) return;
    const keys = Reflect.ownKeys(mark);
    if (
      keys.length !== 2 ||
      keys.some((key) => key !== "index" && key !== "revision") ||
      !integer(mark.index) ||
      mark.index < 0 ||
      mark.index >= data.parts ||
      mark.index <= previous ||
      !Number.isSafeInteger(mark.revision) ||
      (mark.revision as number) < 1
    )
      return;
    previous = mark.index;
  }
  keptMarks = data.parts === parts.length ? (data.marks as Mark[]) : [];
  holdPosition(applyChanged);
}
export function changeThemeMode(mode: string) {
  if (themeMode !== mode) {
    themeMode = mode;
    if (keptMarks.length) applyChanged();
  }
}
