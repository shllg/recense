import { PARENT_TO_FRAME as toFrame } from "@recense/contract/rules";
import { resolveDocLink } from "../../../../../../packages/core/src/links.ts";
import { closeCardFor, showCard, startCards } from "./card.ts";
import {
  changed,
  hideQuietLabel,
  isChangeLabelHost,
  onChangeFocus,
  onChangeLayout,
  onChangePointer,
  onChangeScroll,
  resumeChangeFocus,
} from "./changes.ts";
import { descriptionSpans } from "./description.ts";
import { diagrams } from "./diagram-source.ts";
import { checkDiagramModes, placeDiagram, scanDiagrams } from "./diagrams.ts";
import {
  addLayoutFallback,
  contentPath,
  documentElement,
  documentValue,
  dom,
  elementCall,
  linkHref,
  listen,
  matchMedia,
  namespace,
  nodeType,
  nodeValue,
  post,
  read,
} from "./dom.ts";
import { glossary, markTerms, readGlossary } from "./glossary.ts";
import { collectStructure } from "./headings.ts";
import { imageGallery } from "./images.ts";
import { issueFor, issueLinks, linkIssues, repoHost } from "./issues.ts";
import { parentMessage } from "./messages.ts";
import { isPdfHost, pdfScrollTarget, scanPdfEmbeds, updatePdfEmbeds } from "./pdf-embeds.ts";
import { captureSelection, clearPick, commenting, listenForPicks, syncStop } from "./pick.ts";
import { goTo, holdPosition, onScroll, releasePin, schedulePosition, scroll, scrollTo } from "./position.ts";
import { clearJump, clearSelection, highlight, jump, ranges } from "./selection.ts";
import { theme } from "./theme.ts";

import { postThreadRect, scheduleThreadRect, showThread, threadClick } from "./threads.ts";

addLayoutFallback();
const docs = new Set<string>();
listen(window, "message", (event) => {
  if (event.source !== window.parent || !event.data || typeof event.data !== "object") return;
  const data = parentMessage(event.data, window.URL);
  if (!data) return;
  if (data.type === toFrame.layout) {
    const root = documentElement();
    if (!root) return;
    const attributes: [string, string][] = [["data-recense-layout", data.wide ? "wide" : "narrow"]];
    if ("width" in data)
      attributes.push(
        ["data-recense-width", data.width],
        ["data-recense-prose", String(data.prose)],
        ["data-recense-code", String(data.code)],
      );
    // legacy twin: remove with the emend alias. A page that emend look styled keys its layout rules to these.
    for (const [name, value] of [...attributes]) attributes.push([name.replace("data-recense-", "data-emend-"), value]);
    const changed = attributes.some(([name, value]) => elementCall("getAttribute", root, name) !== value);
    const change = () => {
      for (const [name, value] of attributes) elementCall("setAttribute", root, name, value);
    };
    holdPosition(change, changed ? "layout" : "fixed");
    scheduleThreadRect();
  } else if (data.type === toFrame.changed) {
    changed(data);
    scheduleThreadRect();
  } else if (data.type === toFrame.diagram) {
    placeDiagram(data);
    syncStop();
    scheduleThreadRect();
  } else if (data.type === toFrame.pdfEmbed) updatePdfEmbeds(data);
  else if (data.type === toFrame.commenting) commenting(data);
  else if (data.type === toFrame.theme) {
    theme(data);
    scheduleThreadRect();
  } else if (data.type === toFrame.jump) jump(data);
  else if (data.type === toFrame.jumpClear) clearJump();
  else if (data.type === toFrame.showThread) showThread(data);
  else if (data.type === toFrame.goto) goTo(data);
  else if (data.type === toFrame.repo && !repoHost) {
    linkIssues(data);
    if (data.issues?.length) startCards();
  } else if (data.type === toFrame.docs) {
    docs.clear();
    for (const path of data.paths) docs.add(path);
    if (scanPdfEmbeds(docs)) {
      syncStop();
      scheduleThreadRect();
    }
  } else if (data.type === toFrame.highlight) {
    highlight(data.anchors);
    postThreadRect();
    syncStop();
  } else if (data.type === toFrame.clearSelection) {
    hideQuietLabel();
    clearPick();
    clearSelection();
  } else if (data.type === toFrame.scroll) {
    const range = ranges.get(data.threadId);
    if (range) {
      const node = read(window.Range.prototype, "startContainer", range);
      const element = nodeType(node) === 1 ? node : nodeValue("parentElement", node);
      releasePin();
      if (element) elementCall("scrollIntoView", element, { block: "center" });
      schedulePosition();
    }
  }
});
listenForPicks();
listen(document, "click", threadClick);
listen(document, "mouseup", captureSelection);
for (const type of ["pointerdown", "pointerover", "pointerout", "pointerup"] as const)
  listen(document, type, onChangePointer, { capture: true, passive: true });
for (const type of ["pointercancel", "click", "keydown"] as const) listen(document, type, resumeChangeFocus, true);
for (const type of ["focusin", "focusout"] as const) listen(document, type, onChangeFocus, true);
listen(window, "blur", hideQuietLabel);
listen(document, "keyup", captureSelection);
// Touch selections fire no mouseup or keyup; selectionchange covers them and handle drags.
let settle = 0;
listen(document, "selectionchange", () => {
  window.clearTimeout(settle);
  settle = window.setTimeout(captureSelection, 200);
});
function fragmentTarget(fragment: string, link: Element) {
  const root = dom(window.Node.prototype, "getRootNode", link);
  const roots = root === document ? [document] : [document, root];
  // Document ids take precedence; a shadow link can also address its own root.
  for (const tree of roots) {
    const prototype = tree === document ? window.Document.prototype : window.DocumentFragment.prototype;
    const target = dom(prototype, "getElementById", tree as Document | DocumentFragment, fragment);
    if (target && !descriptionSpans.has(target)) return pdfScrollTarget(target);
  }
  for (const tree of roots) {
    const prototype = tree === document ? window.Document.prototype : window.DocumentFragment.prototype;
    for (const anchor of dom(prototype, "querySelectorAll", tree as Document | DocumentFragment, "a"))
      if (
        namespace(anchor) === "http://www.w3.org/1999/xhtml" &&
        elementCall("getAttribute", anchor, "name") === fragment
      )
        return anchor;
  }
  return null;
}
// Labels can sit inside the document's own links. Cancel their default navigation in
// capture, before either link handling or the bubbling passage click can run.
function docClickPath(event: MouseEvent) {
  const path = dom(window.Event.prototype, "composedPath", event);
  if (!path.some(isChangeLabelHost)) return path;
  dom(window.Event.prototype, "preventDefault", event);
}
let pointerType = "";
listen(
  document,
  "pointerdown",
  (event) => {
    pointerType = event.pointerType;
  },
  true,
);
listen(
  document,
  "keydown",
  () => {
    pointerType = "";
  },
  true,
);
listen(
  document,
  "click",
  (event) => {
    const touch = ((event as PointerEvent).pointerType || pointerType) === "touch";
    pointerType = "";
    if (event.defaultPrevented || event.button !== 0) return;
    const path = docClickPath(event);
    if (!path || path.some(isPdfHost)) return;
    const link = path.find((node): node is Element => node instanceof window.Element && linkHref(node) !== null);
    const issue = link && issueLinks.get(link);
    if (link && issue !== undefined) {
      dom(window.Event.prototype, "preventDefault", event);
      if (touch && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && issueFor(link)) {
        const selection = dom(window.Document.prototype, "getSelection", document);
        if (!selection || read(window.Selection.prototype, "isCollapsed", selection)) {
          showCard(link);
          return;
        }
      }
      post({ type: "recense:issue", number: issue });
      closeCardFor(link);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!link) {
      const gallery = imageGallery(path.find((node) => node instanceof window.Element));
      if (gallery) {
        post(gallery);
        dom(window.Event.prototype, "preventDefault", event);
      }
      return;
    }
    try {
      const current = new window.URL(window.location.href);
      const href = linkHref(link) as string;
      const base = new window.URL(nodeValue("baseURI", document));
      const url = new window.URL(href, base);
      const sameDoc =
        url.origin === current.origin &&
        url.pathname === current.pathname &&
        (!url.search || url.search === current.search);
      // URL parsing normalizes whitespace and accepts fragments that the resolver refuses.
      // Suppress the browser first, even when no bridge navigation is allowed below.
      if (sameDoc) {
        dom(window.Event.prototype, "preventDefault", event);
        if (!url.hash) {
          releasePin();
          scrollTo(0);
          schedulePosition();
          return;
        }
      }
      const entry = contentPath(current.pathname);
      if (!entry) return;
      if (base.origin !== current.origin || !base.pathname.startsWith(entry[1])) return;
      const decodePath = (path: string) =>
        path
          .split("/")
          .map((part) => decodeURIComponent(part))
          .join("/");
      const currentPath = decodePath(entry[2]);
      const known = new Set(docs);
      known.add(currentPath);
      const destination = resolveDocLink(decodePath(base.pathname.slice(entry[1].length)), href, known);
      if (!destination) return;
      dom(window.Event.prototype, "preventDefault", event);
      if (destination.path === currentPath) {
        if (!destination.fragment) {
          releasePin();
          scrollTo(0);
        } else {
          const target = fragmentTarget(destination.fragment, link);
          if (!target) return;
          releasePin();
          scroll(target);
        }
        schedulePosition();
        return;
      }
      post({ type: "recense:navigate", ...destination, fragment: destination.fragment || "" });
    } catch {
      /* Malformed URLs keep their normal link behavior. */
    }
  },
  true,
);
listen(
  document,
  "auxclick",
  (event) => {
    if (event.defaultPrevented || event.button !== 1) return;
    const link = docClickPath(event)?.find(
      (node): node is Element => node instanceof window.Element && linkHref(node) !== null,
    );
    const issue = link && issueLinks.get(link);
    if (!link || issue === undefined) return;
    dom(window.Event.prototype, "preventDefault", event);
    post({ type: "recense:issue", number: issue });
    closeCardFor(link);
  },
  true,
);
listen(window, "scroll", onScroll, { passive: true });
listen(window, "scroll", scheduleThreadRect, { passive: true });
listen(window, "resize", scheduleThreadRect, { passive: true });
listen(window, "resize", schedulePosition, { passive: true });
listen(
  document,
  "scroll",
  (event) => {
    onScroll();
    onChangeScroll(event);
    scheduleThreadRect();
  },
  { capture: true, passive: true },
);
for (const type of ["wheel", "touchmove", "keydown", "pointerdown", "touchend", "pointerup"] as const)
  listen(document, type, schedulePosition, { capture: true, passive: true });
for (const type of [
  "toggle",
  "transitionend",
  "transitioncancel",
  "animationend",
  "animationcancel",
  "load",
] as const) {
  listen(document, type, onChangeLayout, true);
  listen(document, type, scheduleThreadRect, true);
}
listen(matchMedia.call(window, "(prefers-color-scheme: dark)"), "change", checkDiagramModes);
const onDiagramMotionEnd = (event: Event) => {
  const target = read(window.Event.prototype, "target", event);
  if (target instanceof window.Node && diagrams.some(({ pre }) => dom(window.Node.prototype, "contains", target, pre)))
    checkDiagramModes();
};
for (const type of ["transitionend", "transitioncancel", "animationend", "animationcancel"] as const)
  listen(document, type, onDiagramMotionEnd, true);
const ready = () => {
  readGlossary();
  markTerms();
  if (glossary.length) startCards();
  collectStructure();
  post({ type: "recense:ready" });
  scanDiagrams();
  schedulePosition();
};
if (documentValue("readyState") === "loading") listen(document, "DOMContentLoaded", ready, { once: true });
else ready();
