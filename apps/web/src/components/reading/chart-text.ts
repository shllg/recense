import { useSyncExternalStore } from "react";
import { chartFontSize, chartGraphemes, estimateTextWidth, type MeasureText } from "./chart-layout.ts";

const maxCachedWidths = 2000;
let context: CanvasRenderingContext2D | null = null;
let latest: { family: string; digit: number; generation: number; measure: MeasureText } | undefined;
const digitWidths = new Map<string, number>();
let digitGeneration: number | undefined;

export function readChartFont(figure: HTMLElement, generation: number): { family: string; digit: number } {
  const family = getComputedStyle(figure).fontFamily;
  if (digitGeneration !== generation) {
    digitWidths.clear();
    digitGeneration = generation;
  }
  const cached = digitWidths.get(family);
  if (cached !== undefined) return { family, digit: cached };
  const probe = document.createElement("span");
  probe.className = "em-chart-probe";
  probe.setAttribute("aria-hidden", "true");
  probe.textContent = "0123456789";
  figure.append(probe);
  try {
    const digit = probe.getBoundingClientRect().width / 10;
    if (!Number.isFinite(digit) || digit <= 0) return { family, digit: 0 };
    digitWidths.set(family, digit);
    return { family, digit };
  } finally {
    probe.remove();
  }
}

function createMeasure(family: string, digit: number): MeasureText {
  try {
    context ??= document.createElement("canvas").getContext("2d");
  } catch {
    return estimateTextWidth;
  }
  const ctx = context;
  if (!ctx) return estimateTextWidth;
  const widths = new Map<string, number>();
  let digitAdvance = digit || undefined;
  return (text, font) => {
    const key = `${font}:${text}`;
    const cached = widths.get(key);
    if (cached !== undefined) return cached;
    ctx.font = `${chartFontSize[font]}px ${family}`;
    let width = 0;
    if (font === "axis" && /[0-9]/.test(text)) {
      let run = "";
      for (const grapheme of chartGraphemes(text)) {
        if (!/^[0-9]$/.test(grapheme)) {
          run += grapheme;
          continue;
        }
        if (run) width += ctx.measureText(run).width;
        run = "";
        // A hidden probe has no advance yet. Reserve the widest proportional digit until it can be read.
        digitAdvance ??= Math.max(...Array.from("0123456789", (n) => ctx.measureText(n).width));
        width += digitAdvance;
      }
      if (run) width += ctx.measureText(run).width;
    } else {
      width = ctx.measureText(text).width;
    }
    if (widths.size >= maxCachedWidths) widths.clear();
    widths.set(key, width);
    return width;
  };
}

export function chartTextMeasure(family: string, digit: number, generation: number): MeasureText {
  if (latest?.family === family && latest.digit === digit && latest.generation === generation) return latest.measure;
  const measure = createMeasure(family, digit);
  latest = { family, digit, generation, measure };
  return measure;
}

let generation = 0;
let listening = false;
const listeners = new Set<() => void>();

function onFontsLoaded() {
  generation++;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  const fonts = document.fonts;
  if (!fonts) return () => {};
  if (!listening) {
    fonts.addEventListener("loadingdone", onFontsLoaded);
    listening = true;
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useChartFontGeneration(): number {
  return useSyncExternalStore(
    subscribe,
    () => generation,
    () => 0,
  );
}
