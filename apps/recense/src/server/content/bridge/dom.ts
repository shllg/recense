// Window is a global interface: matchMedia lives on the instance.
export const matchMedia = window.matchMedia;
export const getComputedStyle = window.getComputedStyle;
export const ResizeObserverClass = window.ResizeObserver;
export const requestAnimationFrame = window.requestAnimationFrame;
export { omittedHtmlTags as omitted } from "../../../../../../packages/core/src/html-rules.ts";
export const post = (message: object) => window.parent.postMessage(message, "*");

type Method<P, K extends keyof P> = Extract<P[K], (...args: never[]) => unknown>;
export function dom<P, K extends keyof P>(
  prototype: P,
  method: K,
  receiver: NoInfer<P>,
  ...args: Parameters<Method<P, K>>
): ReturnType<Method<P, K>> {
  const fn = prototype[method] as Method<P, K>;
  return Reflect.apply(fn, receiver, args);
}
export function listen<K extends keyof WindowEventMap>(
  target: EventTarget,
  type: K,
  handler: (event: WindowEventMap[K]) => void,
  options?: boolean | AddEventListenerOptions,
) {
  dom(window.EventTarget.prototype, "addEventListener", target, type, handler as EventListener, options);
}
export function elementCall<K extends keyof Element>(
  method: K,
  element: Node,
  ...args: Parameters<Method<Element, K>>
) {
  return dom(window.Element.prototype, method, element as Element, ...args);
}
export function rangeCall<K extends keyof Range>(method: K, range: Range, ...args: Parameters<Method<Range, K>>) {
  return dom(window.Range.prototype, method, range, ...args);
}
export const createRange = () => dom(window.Document.prototype, "createRange", document);
export const descriptor = (prototype: object, name: PropertyKey) => {
  while (prototype) {
    const found = Object.getOwnPropertyDescriptor(prototype, name);
    if (found) return found;
    prototype = Object.getPrototypeOf(prototype);
  }
};

export function read<P extends object, K extends keyof P>(prototype: P, name: K, receiver: NoInfer<P>): P[K] {
  const { get } = descriptor(prototype, name) as { get: (this: P) => P[K] };
  return get.call(receiver);
}
export function write<P extends object, K extends keyof P>(
  prototype: P,
  name: K,
  receiver: NoInfer<P>,
  value: NoInfer<P[K]>,
) {
  const { set } = descriptor(prototype, name) as { set: (this: P, value: P[K]) => void };
  set.call(receiver, value);
}
export const documentValue = <K extends keyof Document>(name: K) => read(window.Document.prototype, name, document);
export const nodeValue = <K extends keyof Node>(name: K, node: Node) => read(window.Node.prototype, name, node);
export const elementValue = <K extends keyof Element>(name: K, element: Node) =>
  read(window.Element.prototype, name, element as Element);
export const nodeType = (node: Node) => nodeValue("nodeType", node);
export const localName = (node: Node) => elementValue("localName", node);
export const namespace = (node: Node) => elementValue("namespaceURI", node);
export const textData = (node: Node) => read(window.CharacterData.prototype, "data", node as CharacterData);
export const children = (node: Node) => nodeValue("childNodes", node);
export const body = () => documentValue("body");
export const documentElement = () => documentValue("documentElement");
export const scroller = () => documentValue("scrollingElement") || documentElement();
// A weak layout fallback: first in the head and in the first cascade layer, so every document-level rule of the doc's own CSS wins.
export function addLayoutFallback() {
  try {
    const fallback = dom(window.Document.prototype, "createElement", document, "style");
    write(window.Element.prototype, "textContent", fallback, "@layer recense-fallback { pre { overflow-x: auto; } }");
    const root = documentElement();
    const first = root && elementValue("firstElementChild", root);
    const parent = first && localName(first) === "head" ? first : root;
    dom(window.Node.prototype, "insertBefore", parent, fallback, nodeValue("firstChild", parent));
  } catch {
    /* The doc renders without the fallback. */
  }
}
export const bounds = (element: Node) => elementCall("getBoundingClientRect", element);
export const laidOut = (element: Node) =>
  typeof window.Element.prototype.checkVisibility === "function"
    ? elementCall("checkVisibility", element)
    : elementCall("getClientRects", element).length > 0;
export const shown = (element: Node) =>
  typeof window.Element.prototype.checkVisibility === "function"
    ? elementCall("checkVisibility", element, {
        opacityProperty: true,
        visibilityProperty: true,
        checkOpacity: true,
        checkVisibilityCSS: true,
      })
    : elementCall("getClientRects", element).length > 0;
export function renderedParent(node: Node): Node | null {
  const type = nodeType(node);
  let slot: HTMLSlotElement | null = null;
  if (type === 1) slot = elementValue("assignedSlot", node);
  if (type === 3) slot = read(window.Text.prototype, "assignedSlot", node as Text);
  return (
    slot ||
    nodeValue("parentNode", node) ||
    (node instanceof window.ShadowRoot ? read(window.ShadowRoot.prototype, "host", node) : null)
  );
}
export const styleOf = (element: Node) => read(window.HTMLElement.prototype, "style", element as HTMLElement);
export const styleCall = <K extends keyof CSSStyleDeclaration>(
  method: K,
  style: CSSStyleDeclaration,
  ...args: Parameters<Method<CSSStyleDeclaration, K>>
) => dom(window.CSSStyleDeclaration.prototype, method, style, ...args);
export function important(element: HTMLElement, properties: Record<string, string>) {
  const style = styleOf(element);
  for (const [key, value] of Object.entries(properties)) styleCall("setProperty", style, key, value, "important");
}
export const createElement = (name: string) => dom(window.Document.prototype, "createElement", document, name);
export const htmlElement = (node: Node) => nodeType(node) === 1 && namespace(node) === "http://www.w3.org/1999/xhtml";
export const createText = (text: string) => dom(window.Document.prototype, "createTextNode", document, text);
export function linkHref(element: Node) {
  const name = localName(element);
  const ns = namespace(element);
  if (ns === "http://www.w3.org/1999/xhtml" && (name === "a" || name === "area"))
    return elementCall("getAttribute", element, "href");
  if (ns === "http://www.w3.org/2000/svg" && name === "a")
    return (
      elementCall("getAttribute", element, "href") ??
      elementCall("getAttributeNS", element, "http://www.w3.org/1999/xlink", "href")
    );
  return null;
}

// Both image paths and document links must stay within the current content key.
export function contentPath(pathname: string) {
  return /^(\/content\/[A-Za-z0-9_-]{43}[0-9a-f]{32}\/)(.*)$/.exec(pathname) as [string, string, string] | null;
}

export const integer = (value: unknown): value is number => Number.isInteger(value);

export const editable = "input,select,textarea,[contenteditable]:not([contenteditable=false])";
export const interactiveControls = [
  "button,summary,label,img,iframe,audio[controls],video[controls]",
  editable,
  "[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem]",
  "[role=menuitemradio],[role=menuitemcheckbox],[role=slider],[role=spinbutton],[role=textbox],[role=combobox]",
].join(",");
export const interactive = `a,area,${interactiveControls}`;
