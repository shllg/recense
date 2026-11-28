import { useSyncExternalStore } from "react";
import { chartFontSize, estimateTextWidth, type MeasureText } from "./chart-layout.ts";

let context: CanvasRenderingContext2D | null = null;
let latest: { fontFamily: string; generation: number; measure: MeasureText } | undefined;

function createMeasure(fontFamily: string): MeasureText {
  try {
    context ??= document.createElement("canvas").getContext("2d");
  } catch {
    return estimateTextWidth;
  }
  const ctx = context;
  if (!ctx) return estimateTextWidth;
  const widths = new Map<string, number>();
  return (text, font) => {
    // Axis text uses tabular digits in SVG. Canvas has no font-variant-numeric setting.
    const sample = font === "axis" ? text.replace(/[0-9]/g, "0") : text;
    const key = `${font}:${sample}`;
    const cached = widths.get(key);
    if (cached !== undefined) return cached;
    ctx.font = `${chartFontSize[font]}px ${fontFamily}`;
    const width = ctx.measureText(sample).width;
    widths.set(key, width);
    return width;
  };
}

export function chartTextMeasure(fontFamily: string, generation: number): MeasureText {
  if (latest?.fontFamily === fontFamily && latest.generation === generation) return latest.measure;
  const measure = createMeasure(fontFamily);
  latest = { fontFamily, generation, measure };
  return measure;
}

let generation = 0;
const listeners = new Set<() => void>();

function onFontsLoaded() {
  generation++;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  const fonts = document.fonts;
  if (!fonts) return () => {};
  if (listeners.size === 0) fonts.addEventListener("loadingdone", onFontsLoaded);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) fonts.removeEventListener("loadingdone", onFontsLoaded);
  };
}

export function useChartFontGeneration(): number {
  return useSyncExternalStore(
    subscribe,
    () => generation,
    () => 0,
  );
}
