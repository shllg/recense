import {
  DIAGRAM_COUNT_MAX,
  DIAGRAM_DIMENSION_MAX,
  DIAGRAM_REQUEST_MAX,
  DIAGRAM_SOURCE_MAX,
  DIAGRAM_SVG_MAX,
  DIAGRAM_TOTAL_MAX,
} from "@recense/contract/rules";
import { diagramChanged } from "./changes.ts";
import { type Diagram, diagrams, updateDiagramSource } from "./diagram-source.ts";
import {
  body,
  bounds,
  children,
  createElement,
  documentElement,
  dom,
  elementCall,
  getComputedStyle,
  integer,
  localName,
  namespace,
  nodeType,
  nodeValue,
  post,
  read,
  styleCall,
  styleOf,
  textData,
  write,
} from "./dom.ts";
import { nodes } from "./headings.ts";
import { holdPosition } from "./position.ts";
import { markedRanges } from "./selection.ts";

let diagramRequest = 0;
function diagramMode(pre: Node) {
  try {
    const parent = nodeValue("parentElement", pre) || documentElement();
    const computed = getComputedStyle.call(window, parent);
    const color = styleCall("getPropertyValue", computed, "color");
    const canvas = createElement("canvas");
    write(window.HTMLCanvasElement.prototype, "width", canvas as HTMLCanvasElement, 1);
    write(window.HTMLCanvasElement.prototype, "height", canvas as HTMLCanvasElement, 1);
    const context = dom(window.HTMLCanvasElement.prototype, "getContext", canvas as HTMLCanvasElement, "2d", {
      colorSpace: "srgb",
    }) as CanvasRenderingContext2D | null;
    if (!context) return "light";
    const prototype = window.CanvasRenderingContext2D.prototype;
    write(prototype, "fillStyle", context, color);
    dom(prototype, "fillRect", context, 0, 0, 1, 1);
    const pixel = dom(prototype, "getImageData", context, 0, 0, 1, 1);
    const rgb = read(window.ImageData.prototype, "data", pixel);
    const linear = (byte: number) => {
      const value = byte / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return linear(rgb[0] as number) * 0.2126 + linear(rgb[1] as number) * 0.7152 + linear(rgb[2] as number) * 0.0722 >
      0.179
      ? "dark"
      : "light";
  } catch {
    return "light";
  }
}
function postDiagrams() {
  if (!diagrams.length || diagramRequest === DIAGRAM_REQUEST_MAX) return;
  post({
    type: "recense:diagrams",
    request: ++diagramRequest,
    diagrams: diagrams.map(({ pre, host, source, mode }) => ({
      source,
      mode,
      width: Math.max(1, Math.min(DIAGRAM_DIMENSION_MAX, Math.round(bounds(host || pre).width) || 1)),
    })),
  });
}
function diagramPre(pre: Node) {
  if (nodeType(pre) !== 1 || namespace(pre) !== "http://www.w3.org/1999/xhtml" || localName(pre) !== "pre")
    return false;
  if ((elementCall("getAttribute", pre, "class") || "").split(/[\t\n\f\r ]+/).includes("mermaid")) return true;
  let code = false;
  for (const child of children(pre)) {
    const type = nodeType(child);
    if (type === 1) {
      if (
        code ||
        namespace(child) !== "http://www.w3.org/1999/xhtml" ||
        localName(child) !== "code" ||
        !(elementCall("getAttribute", child, "class") || "").split(/[\t\n\f\r ]+/).includes("language-mermaid")
      )
        return false;
      code = true;
    } else if (type !== 8 && (type !== 3 || /[^\t\n\f\r ]/.test(textData(child)))) return false;
  }
  return code;
}
export function scanDiagrams() {
  if (!body()) return;
  let total = 0,
    earlier: Node | undefined;
  for (const pre of nodes(body())) {
    if (!diagramPre(pre)) continue;
    if (earlier && dom(window.Node.prototype, "contains", earlier, pre)) continue;
    earlier = pre;
    const source = nodeValue("textContent", pre) as string;
    if (!source.trim() || source.length > DIAGRAM_SOURCE_MAX) continue;
    if (total + source.length > DIAGRAM_TOTAL_MAX) break;
    total += source.length;
    diagrams.push({ pre, source, mode: diagramMode(pre) });
    if (diagrams.length === DIAGRAM_COUNT_MAX) break;
  }
  postDiagrams();
}
export function checkDiagramModes() {
  let changed = false;
  for (const diagram of diagrams) {
    const mode = diagramMode(diagram.pre);
    if (mode !== diagram.mode) {
      diagram.mode = mode;
      changed = true;
    }
  }
  if (changed) postDiagrams();
}
export function placeDiagram(data: Record<string, unknown>) {
  if (data.request !== diagramRequest || !integer(data.index) || data.index < 0 || data.index >= diagrams.length)
    return;
  const dimension = (value: unknown) => integer(value) && value >= 1 && value <= DIAGRAM_DIMENSION_MAX;
  const keys =
    data.svg === null ? ["type", "request", "index", "svg"] : ["type", "request", "index", "svg", "width", "height"];
  if (Object.keys(data).length !== keys.length || Object.keys(data).some((key) => !keys.includes(key))) return;
  if (
    data.svg !== null &&
    (typeof data.svg !== "string" ||
      data.svg.length > DIAGRAM_SVG_MAX ||
      !data.svg.startsWith("<svg") ||
      !data.svg.isWellFormed() ||
      !dimension(data.width) ||
      !dimension(data.height))
  )
    return;
  const diagram = diagrams[data.index] as Diagram;
  if (data.svg === null && !diagram.host) return;
  holdPosition(() => {
    const style = styleOf(diagram.pre);
    if (data.svg === null) {
      dom(
        window.Node.prototype,
        "removeChild",
        nodeValue("parentNode", diagram.host as Node) as Node,
        diagram.host as Node,
      );
      diagram.host = diagram.img = undefined;
      updateDiagramSource(diagram, markedRanges());
      diagramChanged(diagram);
      return;
    }
    if (!diagram.host) {
      const host = createElement("div");
      elementCall("setAttribute", host, "data-recense-diagram", "");
      const shadow = elementCall("attachShadow", host, { mode: "closed" });
      const img = createElement("img");
      elementCall("setAttribute", img, "alt", "Diagram");
      const imageStyle = styleOf(img);
      for (const [name, value] of [
        ["display", "block"],
        ["max-width", "100%"],
        ["height", "auto"],
      ] as const)
        styleCall("setProperty", imageStyle, name, value);
      dom(window.Node.prototype, "appendChild", shadow, createElement("slot"));
      dom(window.Node.prototype, "appendChild", shadow, img);
      dom(window.Node.prototype, "insertBefore", nodeValue("parentNode", diagram.pre) as Node, host, diagram.pre);
      diagram.host = host;
      diagram.img = img;
      diagram.display = styleCall("getPropertyValue", style, "display");
      diagram.priority = styleCall("getPropertyPriority", style, "display");
    }
    elementCall("setAttribute", diagram.img as Node, "width", String(data.width));
    elementCall("setAttribute", diagram.img as Node, "height", String(data.height));
    elementCall(
      "setAttribute",
      diagram.img as Node,
      "src",
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.svg as string)}`,
    );
    updateDiagramSource(diagram, markedRanges());
    diagramChanged(diagram);
  });
}
