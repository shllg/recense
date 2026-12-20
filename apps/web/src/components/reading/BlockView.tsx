import { parsePinPercentages, type RenderedBlock } from "@recense/contract";
import { Maximize2 } from "lucide-react";
import { type PointerEvent, use, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { viewportKey } from "../../../../../packages/core/src/render/media-view.ts";
import { Button } from "../ui/Button.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { ChartBlock } from "./ChartBlock.tsx";
import { MermaidBlock } from "./MermaidBlock.tsx";
import { PdfCard, type PdfCardHost } from "./PdfCard.tsx";
import { cannotPlayRecording, markRemoved, markUnplayable, RemovedMedia } from "./screenshots.ts";

/** A comment's server-rendered, sanitized Markdown. Like BlockView, the only other place that sets HTML. */
export function CommentHtml({ html }: { html: string }) {
  // biome-ignore lint/security/noDangerouslySetInnerHtml: ThreadView.comments[].html comes from the server's sanitize pipeline, like RenderedBlock.html.
  return <div className="em-prose em-comment-html" dangerouslySetInnerHTML={{ __html: html }} />;
}

const SIDE = /^[1-9][0-9]{0,4}$/;
const MAX_SIDE = 65535;
const pinProperties = ["--recense-pin-x", "--recense-pin-y", "--recense-pin-w", "--recense-pin-h"];
const recording = "span.recense-media-recording > video:not([data-removed])";

type PairMode = "before" | "after" | "side" | "wipe" | "diff";
type PairView = { element: HTMLElement; key: string; diff: boolean; wipe: boolean };
type Pairs = {
  groups: PairView[][];
  names: Map<string, string>;
  hosts: HTMLSpanElement[];
};

function pairModeForReveal(mode: PairMode, target: "before" | "after" | "diff", view: PairView): PairMode {
  if (mode === "side" || (mode === "diff" && !view.diff) || (mode === "wipe" && !view.wipe)) return mode;
  return target;
}

/** Blocks stored before the rename carry `emend-media-*` classes; they read like the current ones. */
const mediaHas = (element: Element | null | undefined, suffix: string) =>
  !!element?.classList.contains(`recense-media-${suffix}`) || !!element?.classList.contains(`emend-media-${suffix}`);

function readPairs(prose: HTMLElement): Pairs | undefined {
  const paragraphs = prose.querySelectorAll<HTMLElement>("p:is(.recense-media-pair, .emend-media-pair)");
  if (!paragraphs.length) return;
  const names = new Map<string, string>();
  const hosts: HTMLSpanElement[] = [];
  const groups = Array.from(paragraphs, (paragraph) => {
    const multiple = paragraph.classList.contains("recense-media-views");
    const views = multiple ? paragraph.querySelectorAll<HTMLElement>(":scope > .recense-media-view") : [paragraph];
    return Array.from(views, (element) => {
      const name = element.dataset.recenseView ?? "";
      const key = viewportKey(name);
      if (key && !names.has(key)) names.set(key, name);
      // A wipe would clip the notice or cover it with the surviving shot. This pair
      // stays side by side even when another pair in the block is in wipe mode.
      if (element.querySelector(":scope > [data-recense-removed]:nth-child(-n + 2)"))
        element.classList.remove("recense-media-wipe");
      const wipe = element.classList.contains("recense-media-wipe");
      if (wipe) {
        const host = document.createElement("span");
        host.className = "em-wipe-host";
        element.append(host);
        hosts.push(host);
      }
      return {
        element,
        key,
        wipe,
        diff: multiple ? element.classList.contains("recense-media-view-diff") : mediaHas(element, "pair-diff"),
      };
    });
  });
  return { groups, names, hosts };
}

function selectView(pairs: Pairs, requested: string | undefined, mode: PairMode) {
  const key = requested && pairs.names.has(requested) ? requested : pairs.names.keys().next().value;
  const active = pairs.groups.map((group) => group.find((view) => view.key === key) ?? group[0]);
  const diff = active.some((view) => view?.diff);
  const wipe = active.some((view) => view?.wipe);
  if ((mode === "diff" && !diff) || (mode === "wipe" && !wipe)) mode = "side";
  return { pairs, key, active, diff, wipe, mode };
}

type Comparison = ReturnType<typeof selectView>;

function markActive({ pairs, active }: Comparison) {
  for (const [index, group] of pairs.groups.entries()) {
    for (const view of group) {
      if (view.key) view.element.toggleAttribute("data-recense-active", view === active[index]);
    }
  }
}

function PairButtons<T extends string>({
  label,
  buttons,
  selected,
  onSelect,
}: {
  label: string;
  buttons: readonly (readonly [T, string])[];
  selected?: T;
  onSelect: (value: T) => void;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: screenshot view buttons form an ARIA group, not a form fieldset.
    <div
      className="em-pair-modes mb-2 inline-flex max-w-full select-none flex-wrap gap-0.5 rounded-md border border-line-1 bg-sunken p-0.5"
      role="group"
      aria-label={label}
    >
      {buttons.map(([value, name]) => (
        <Button
          key={value}
          variant="ghost"
          size="sm"
          className="max-w-full aria-pressed:bg-raised aria-pressed:text-fg-1 aria-pressed:shadow-1"
          aria-pressed={selected === value}
          onClick={() => onSelect(value)}
        >
          <span className="min-w-0 truncate" dir={label === "Viewport" ? "auto" : undefined}>
            {name}
          </span>
        </Button>
      ))}
    </div>
  );
}

const modes = [
  ["before", "Before"],
  ["after", "After"],
  ["side", "Side by side"],
  ["wipe", "Wipe"],
  ["diff", "Diff"],
] as const;

const clamp = (value: number) => Math.min(100, Math.max(0, Math.round(value)));

/** Only the dividers render during a drag. All views in this block share their position. */
function WipeHandles({ hosts }: { hosts: HTMLSpanElement[] }) {
  const [position, setPosition] = useState(50);
  const pointer = useRef<number | null>(null);
  useLayoutEffect(() => {
    for (const host of hosts) host.parentElement?.style.setProperty("--recense-wipe", `${position}%`);
  }, [hosts, position]);
  const move = (event: PointerEvent<HTMLSpanElement>) => {
    if (pointer.current !== event.pointerId) return;
    const rect = event.currentTarget.parentElement?.getBoundingClientRect();
    if (rect?.width) setPosition(clamp(((event.clientX - rect.left) / rect.width) * 100));
  };
  const end = (event: PointerEvent<HTMLSpanElement>) => {
    if (pointer.current === event.pointerId) pointer.current = null;
  };
  return hosts.map((host, index) =>
    createPortal(
      <span
        className="em-wipe-handle"
        role="slider"
        tabIndex={0}
        aria-label="Before and After divider"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={position}
        aria-valuetext={`${position}%`}
        onPointerDown={(event) => {
          if (event.button !== 0 || pointer.current !== null) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          pointer.current = event.pointerId;
          move(event);
        }}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        onKeyDown={(event) => {
          const next = {
            ArrowLeft: position - 2,
            ArrowDown: position - 2,
            ArrowRight: position + 2,
            ArrowUp: position + 2,
            PageDown: position - 10,
            PageUp: position + 10,
            Home: 0,
            End: 100,
          }[event.key];
          if (next === undefined) return;
          event.preventDefault();
          event.stopPropagation();
          setPosition(clamp(next));
        }}
        onMouseUpCapture={(event) => event.stopPropagation()}
        onKeyUpCapture={(event) => event.stopPropagation()}
        onClickCapture={(event) => event.stopPropagation()}
      />,
      host,
      index,
    ),
  );
}

/**
 * A prose block. Only an image whose wrapper is `span.recense-media.recense-media-sized` carries the
 * server's pixel size in `width` and `height`; any other media image may hold an author's numbers
 * (revisions stored before the marker), so its size is never used.
 */
function ProseBlock({ block, attributes }: { block: RenderedBlock; attributes: Record<string, string> }) {
  const ref = useRef<HTMLDivElement>(null);
  const removed = use(RemovedMedia);
  const { html } = block;
  useLayoutEffect(() => {
    if (ref.current && removed && html.includes("data-removed")) return markRemoved(ref.current, removed);
  }, [html, removed]);
  const [comparison, setComparison] = useState<Comparison>();
  const [enlargeHosts, setEnlargeHosts] = useState<HTMLSpanElement[]>();
  const [pdfHosts, setPdfHosts] = useState<PdfCardHost[]>();
  useLayoutEffect(() => {
    const prose = ref.current;
    if (!prose || !html.includes("recense-pdf-card")) {
      setPdfHosts(undefined);
      return;
    }
    const links = prose.querySelectorAll<HTMLAnchorElement>("a.recense-pdf-card[href]");
    setPdfHosts(
      Array.from(links, (host) => ({
        host,
        path: new URLSearchParams(host.search).get("doc") ?? "",
        details: host.querySelector(":scope > .recense-pdf-details"),
      })),
    );
  }, [html]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: replacing the block HTML creates new players.
  useLayoutEffect(() => {
    const prose = ref.current;
    if (!prose) return;
    const players = prose.querySelectorAll<HTMLVideoElement>(recording);
    if (!players.length) {
      setEnlargeHosts(undefined);
      return;
    }
    const hosts = new Map<HTMLElement, HTMLSpanElement>();
    const onMediaEvent = (event: Event) => {
      const video = event.target;
      if (video instanceof HTMLVideoElement && video.matches(recording))
        markUnplayable(video, event.type === "error" && cannotPlayRecording(video));
    };
    // Media events do not bubble. A cached recording may already have failed.
    prose.addEventListener("error", onMediaEvent, true);
    prose.addEventListener("canplay", onMediaEvent, true);
    prose.addEventListener("loadeddata", onMediaEvent, true);
    for (const video of players) {
      const wrapper = video.parentElement;
      if (wrapper?.matches("span.recense-media.recense-media-recording") && !hosts.has(wrapper)) {
        const host = document.createElement("span");
        host.className = "recense-media-enlarge";
        wrapper.append(host);
        hosts.set(wrapper, host);
      }
      markUnplayable(video, cannotPlayRecording(video));
    }
    setEnlargeHosts([...hosts.values()]);
    return () => {
      for (const host of hosts.values()) host.remove();
      prose.removeEventListener("error", onMediaEvent, true);
      prose.removeEventListener("canplay", onMediaEvent, true);
      prose.removeEventListener("loadeddata", onMediaEvent, true);
    };
  }, [html]);
  // CSS cannot read attribute numbers in every browser yet, so the app copies them into custom properties.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the images change only when the block's HTML does.
  useLayoutEffect(() => {
    for (const image of ref.current?.querySelectorAll("span:is(.recense-media, .emend-media) > img") ?? []) {
      const wrapper = image.parentElement;
      if (!wrapper) continue;
      const width = image.getAttribute("width") ?? "";
      const height = image.getAttribute("height") ?? "";
      if (
        !wrapper.hasAttribute("data-recense-removed") &&
        mediaHas(wrapper, "sized") &&
        SIDE.test(width) &&
        SIDE.test(height) &&
        Number(width) <= MAX_SIDE &&
        Number(height) <= MAX_SIDE
      ) {
        wrapper.style.setProperty("--recense-media-w", String(Number(width)));
        wrapper.style.setProperty("--recense-media-h", String(Number(height)));
      } else {
        wrapper.style.removeProperty("--recense-media-w");
        wrapper.style.removeProperty("--recense-media-h");
      }
    }
  }, [html]);
  useLayoutEffect(() => {
    if (!html.includes("recense-media-pin")) return;
    const selector = "span.recense-media.recense-media-sized:not([data-recense-removed]) .recense-media-pin";
    for (const marker of ref.current?.querySelectorAll<HTMLElement>(selector) ?? []) {
      const values = parsePinPercentages(marker.dataset.recensePin);
      marker.toggleAttribute("data-recense-invalid", !values);
      for (const [i, property] of pinProperties.entries()) {
        if (values) marker.style.setProperty(property, `${values[i]}%`);
        else marker.style.removeProperty(property);
      }
    }
  }, [html]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: new HTML replaces every view and portal host.
  useLayoutEffect(() => {
    const prose = ref.current;
    if (!prose) return;
    const pairs = readPairs(prose);
    setComparison((previous) => (pairs ? selectView(pairs, previous?.key, previous?.mode ?? "side") : undefined));
    return () => {
      for (const host of pairs?.hosts ?? []) host.remove();
    };
  }, [html]);

  useLayoutEffect(() => {
    const prose = ref.current;
    if (!prose || !comparison) return;
    markActive(comparison);
    const reveal = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const { pairs, key, mode } = comparison;
      const targetView = pairs.groups.flat().find(({ element }) => element === target);
      let next: Comparison;
      if (target === prose) {
        next = selectView(pairs, key, "side");
      } else if (targetView) {
        next = selectView(pairs, targetView.key, "side");
      } else {
        const media = target.closest(":is(.recense-media, .emend-media)");
        if (!media) return;
        const view = pairs.groups.flat().find(({ element }) => element === media.parentElement);
        if (!view) return;
        const images = view.element.querySelectorAll(":scope > :is(.recense-media, .emend-media)");
        const shot = mediaHas(media, "diff") ? "diff" : images[0] === media ? "before" : "after";
        const viewport = comparison.active.includes(view) ? key : view.key;
        next = selectView(pairs, viewport, pairModeForReveal(mode, shot, view));
      }
      // Navigation scrolls and measures before React commits the state update.
      markActive(next);
      prose.setAttribute("data-pair-mode", next.mode);
      setComparison(next);
    };
    prose.addEventListener("recense:reveal-reading", reveal);
    return () => prose.removeEventListener("recense:reveal-reading", reveal);
  }, [comparison]);
  return (
    <>
      {comparison && comparison.pairs.names.size >= 2 && (
        <PairButtons
          key="viewports"
          label="Viewport"
          buttons={[...comparison.pairs.names]}
          selected={comparison.key}
          onSelect={(key) => setComparison((current) => current && selectView(current.pairs, key, current.mode))}
        />
      )}
      {comparison && (
        <PairButtons
          key="modes"
          label="Compare screenshots"
          buttons={modes.filter(
            ([value]) => (value !== "diff" || comparison.diff) && (value !== "wipe" || comparison.wipe),
          )}
          selected={comparison.mode}
          onSelect={(mode) => setComparison((current) => current && { ...current, mode })}
        />
      )}
      <div
        key="prose"
        {...attributes}
        ref={ref}
        className="em-prose"
        data-pair-mode={comparison?.mode}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: RenderedBlock.html is sanitized by the server; this is the sole rendering boundary.
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {comparison?.pairs.hosts.length ? <WipeHandles key={block.id} hosts={comparison.pairs.hosts} /> : null}
      {pdfHosts?.map((card, index) => createPortal(<PdfCard {...card} />, card.host, index))}
      {enlargeHosts?.map((host, index) =>
        createPortal(
          <IconButton
            icon={Maximize2}
            label="Enlarge recording"
            size="sm"
            aria-haspopup="dialog"
            data-lightbox-recording=""
            onMouseUpCapture={(event) => event.stopPropagation()}
            onKeyUpCapture={(event) => event.stopPropagation()}
          />,
          host,
          index,
        ),
      )}
    </>
  );
}

export function BlockView({ block }: { block: RenderedBlock }) {
  const attributes = {
    id: `block-${block.id}`,
    "data-block-id": block.id,
    "data-block-kind": block.kind,
    "data-block-text": block.text,
  };
  if (block.kind === "chart")
    return (
      <div {...attributes}>
        <ChartBlock source={block.source ?? block.text} />
      </div>
    );
  return block.kind === "diagram" ? (
    <div {...attributes}>
      <MermaidBlock source={block.source ?? block.text} />
    </div>
  ) : (
    <ProseBlock block={block} attributes={attributes} />
  );
}
