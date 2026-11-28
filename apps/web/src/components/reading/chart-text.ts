import { useSyncExternalStore } from "react";
import { chartFontSize, estimateTextWidth, type MeasureText } from "./chart-layout.ts";

const maxCachedWidths = 2000;
let context: CanvasRenderingContext2D | null = null;
let latest: { family: string; digit: number; generation: number; measure: MeasureText } | undefined;

export function readChartFont(figure: HTMLElement): { family: string; digit: number } {
  const family = getComputedStyle(figure).fontFamily;
  const probe = document.createElement("span");
  probe.className = "em-chart-probe";
  probe.setAttribute("aria-hidden", "true");
  probe.textContent = "0123456789";
  figure.append(probe);
  try {
    const digit = probe.getBoundingClientRect().width / 10;
    return { family, digit: Number.isFinite(digit) && digit > 0 ? digit : 0 };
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
  let zeroWidth: number | undefined;
  return (text, font) => {
    // Axis text uses tabular digits in SVG. Canvas has no font-variant-numeric setting.
    const sample = font === "axis" ? text.replace(/[0-9]/g, "0") : text;
    const key = `${font}:${sample}`;
    const cached = widths.get(key);
    if (cached !== undefined) return cached;
    ctx.font = `${chartFontSize[font]}px ${family}`;
    let width = ctx.measureText(sample).width;
    if (font === "axis" && digit > 0) {
      const count = sample.match(/0/g)?.length ?? 0;
      if (count) {
        zeroWidth ??= ctx.measureText("0").width;
        width -= count * (zeroWidth - digit);
      }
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
