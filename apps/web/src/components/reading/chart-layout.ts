import type { ChartSpec } from "@recense/contract";

const exact = new Intl.NumberFormat("en-US", { maximumFractionDigits: 20 });
const decimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const small = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 3 });
const scientific = new Intl.NumberFormat("en-US", { notation: "scientific", maximumSignificantDigits: 3 });
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 4 });

function withUnit(number: string, unit?: string) {
  return unit ? number + (unit === "%" ? "%" : ` ${unit}`) : number;
}

export function formatChartExact(value: number, unit?: string) {
  const number = exact.format(value || 0);
  // Fractions needing more than 20 decimal places still have a round-trip string.
  return withUnit(value < 1 && Number(number) !== value ? String(value) : number, unit);
}

export function formatChartLabel(value: number, unit?: string) {
  if (value === 0) return withUnit("0", unit);
  const format = value < 1e-6 ? scientific : value < 1 ? small : value < 10_000 ? decimal : compact;
  return withUnit(format.format(value), unit);
}

function formatChartTick(value: number, fractionDigits: number, unit?: string) {
  // Even the 2.5 steps need at most three significant digits across five intervals.
  const rounded = Number(fractionDigits <= 20 ? value.toFixed(fractionDigits) : value.toPrecision(3));
  if (rounded >= 10_000) return withUnit(compact.format(rounded), unit);
  return withUnit(rounded < 1e-6 ? String(rounded) : exact.format(rounded), unit);
}

export function chartWidth(width: number) {
  return width > 0 && Number.isFinite(width) ? Math.max(200, Math.min(960, Math.floor(width))) : 480;
}

export function niceScale(maximum: number) {
  const max = maximum || 1;
  // Subnormal values can underflow when divided into five intervals.
  const exponent = Math.floor(Math.log10(max / 5 || Number.MIN_VALUE));
  const power = Math.max(Number.MIN_VALUE, 10 ** exponent);
  const factor = [1, 2, 2.5, 5, 10].find((n) => n * power * 5 >= max) ?? 10;
  const step = factor * power;
  const count = [1, 2, 3, 4, 5].find((n) => n * step >= max) ?? 5;
  const fractionDigits = Math.max(0, (factor === 2.5 ? 1 : 0) - exponent);
  return { step, fractionDigits, axisMax: step * count, ticks: Array.from({ length: count + 1 }, (_, i) => i * step) };
}

type Spec<T extends ChartSpec["type"]> = Extract<ChartSpec, { type: T }>;
type Series = ChartSpec["series"][number];
export type ChartFont = "axis" | "label" | "heading";
export type MeasureText = (text: string, font: ChartFont) => number;
// Font sizes follow .em-chart-axis, .em-chart-value, .em-chart-label and .em-chart-heading in reading.css.
export const chartFontSize = { axis: 12, label: 12, heading: 13 } as const;
const wideGlyph =
  /[\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Hang}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6\p{Extended_Pictographic}]/u;
export const estimateTextWidth: MeasureText = (text, font) => {
  let width = 0;
  for (const glyph of text) width += wideGlyph.test(glyph) ? chartFontSize[font] : 7;
  return width;
};
const reserve = (values: string[], measure: MeasureText) =>
  Math.max(...values.map((value) => measure(value, "axis"))) + 8;
const maximum = (spec: ChartSpec) => Math.max(...spec.series.flatMap(({ values }) => values));

const segmenter =
  typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

export function chartGraphemes(text: string): string[] {
  if (segmenter) return Array.from(segmenter.segment(text), ({ segment }) => segment);
  return text.match(/[0-9][\p{M}\u200d]+|./gsu) ?? [];
}

export function digitRuns(text: string) {
  const runs: { text: string; digits: boolean }[] = [];
  for (const grapheme of chartGraphemes(text)) {
    const digits = /^[0-9]$/.test(grapheme);
    const previous = runs.at(-1);
    if (previous?.digits === digits) previous.text += grapheme;
    else runs.push({ text: grapheme, digits });
  }
  return runs;
}

export function labelLines(text: string, width: number, baseline: number, measure: MeasureText, font: ChartFont) {
  const lines: string[] = [];
  let line = "";
  for (const word of text.trim().split(/\s+/u)) {
    const next = line ? `${line} ${word}` : word;
    if (measure(next, font) <= width) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = word;
    if (measure(word, font) <= width) continue;
    line = "";
    const pieces = chartGraphemes(word).flatMap((grapheme) => {
      return measure(grapheme, font) > width ? Array.from(grapheme) : grapheme;
    });
    for (const piece of pieces) {
      if (line && measure(line + piece, font) > width) {
        lines.push(line);
        line = "";
      }
      line += piece;
    }
  }
  lines.push(line);
  return lines.map((text, i) => ({ text, y: baseline + i * 16 }));
}

function barPath(length: number, y: number) {
  if (length === 0) return null;
  const radius = Math.min(4, length);
  const edge = length - radius;
  return `M0 ${y}H${edge}a${radius} ${radius} 0 0 1 ${radius} ${radius}v${12 - 2 * radius}a${radius} ${radius} 0 0 1 ${-radius} ${radius}H0Z`;
}

export function layoutBars(spec: Spec<"bar">, availableWidth: number, measure: MeasureText = estimateTextWidth) {
  const { axisMax } = niceScale(maximum(spec));
  const formatted = spec.series.flatMap(({ values }) => values.map((n) => formatChartLabel(n, spec.unit)));
  const gutter = reserve(formatted, measure);
  // When the value gutter leaves too little plot space, the figure scrolls horizontally.
  const width = Math.max(availableWidth, gutter + 32);
  const barSpace = width - gutter;
  let top = 0;
  const rows = spec.labels.map((label, index) => {
    const heading = labelLines(label, width, top + 13, measure, "heading");
    const barTop = top + heading.length * 16 + 4;
    const bars = spec.series.map(({ name, values }, s) => {
      const n = values[index] as number;
      const value = formatChartLabel(n, spec.unit);
      const length = (n / axisMax) * barSpace;
      const y = barTop + s * 14;
      return {
        name,
        length,
        path: barPath(length, y),
        value,
        valueX: length + 6,
        valueY: y + 6,
        title: `${label} · ${name}: ${formatChartExact(n, spec.unit)}`,
      };
    });
    top = barTop + bars.length * 14 - 2 + 14;
    return { heading, bars, barTop };
  });
  return { width, rows, barSpace, baselineTop: rows[0]?.barTop ?? 0, height: top - 14 };
}

const lastValue = (series: Series) => series.values.at(-1) as number;

function seriesLine(spec: ChartSpec, series: Series, x: (index: number) => number, y: (n: number) => number) {
  const points = series.values.map((n, i) => {
    const value = formatChartExact(n, spec.unit);
    const label = spec.labels?.[i] ?? String(i + 1);
    return { x: x(i), y: y(n), title: `${label} · ${series.name}: ${value}` };
  });
  const end = points[points.length - 1] as (typeof points)[number];
  return {
    name: series.name,
    points,
    end,
    coordinates: points.map(({ x, y }) => `${x},${y}`).join(" "),
    value: formatChartLabel(lastValue(series), spec.unit),
    valueX: end.x + 8,
  };
}
export type SeriesLine = ReturnType<typeof seriesLine>;

type LabelRow = { left: number; right: number };

function rowsCollide(a: LabelRow[], b: LabelRow[]) {
  return a.some((row, i) => {
    const other = b[i];
    return other && row.left < other.right + 8 && other.left < row.right + 8;
  });
}

function wholeWordPair(first: string, last: string, width: number, measure: MeasureText) {
  function runs(label: string) {
    const words = label.trim().split(/\s+/u);
    const runsByStart = words.map((_, start) => {
      const choices = [];
      for (let end = words.length; end > start; end--) {
        const text = words.slice(start, end).join(" ");
        choices.push({ end, text, width: measure(text, "label") });
      }
      return choices;
    });
    runsByStart.push([{ end: words.length, text: "", width: 0 }]);
    return runsByStart;
  }

  const starts = runs(first);
  const ends = runs(last);
  type State = { i: number; j: number; firstRows: string[]; lastRows: string[] };
  const queue: State[] = [{ i: 0, j: 0, firstRows: [], lastRows: [] }];
  const visited = new Set([0]);
  // Each step adds one row. The first path to a word-index pair uses the fewest rows.
  for (const { i, j, firstRows, lastRows } of queue) {
    if (i === starts.length - 1 && j === ends.length - 1) return [firstRows, lastRows] as const;
    for (const a of starts[i] ?? []) {
      for (const b of ends[j] ?? []) {
        const gap = a.text && b.text ? 8 : 0;
        if (a.width + gap + b.width > width) continue;
        const key = a.end * ends.length + b.end;
        if (visited.has(key)) continue;
        visited.add(key);
        queue.push({
          i: a.end,
          j: b.end,
          firstRows: a.text ? [...firstRows, a.text] : firstRows,
          lastRows: b.text ? [...lastRows, b.text] : lastRows,
        });
      }
    }
  }
}

function lineLabels(labels: string[], x: (i: number) => number, width: number, measure: MeasureText) {
  const last = labels.length - 1;
  function measureWrap(lines: { text: string; y: number }[], limit: number, split: boolean) {
    const widths = lines.map(({ text }) => measure(text, "label"));
    const widest = Math.max(...widths);
    return { lines, widths, widest, split, overflow: widest > limit };
  }
  function fromRows(rows: string[]) {
    const lines = rows.map((text, i) => ({ text, y: 166 + 16 * i }));
    return measureWrap(lines, width, false);
  }
  function wrap(index: number, limit: number) {
    const text = labels[index] as string;
    const lines = labelLines(text, limit, 166, measure, "label");
    const split = lines.map(({ text }) => text).join(" ") !== text.trim().replace(/\s+/gu, " ");
    return measureWrap(lines, limit, split);
  }
  type Wrap = ReturnType<typeof wrap>;

  function wholeWordWraps(index: number, initial: Wrap) {
    const wraps: Wrap[] = [];
    let wrapped = initial;
    while (!wrapped.split && !wrapped.overflow) {
      wraps.push(wrapped);
      // Below its widest row the greedy wrap must change, split a word or overflow.
      const limit = wrapped.widest - 0.001;
      if (limit <= 0) break;
      wrapped = wrap(index, limit);
    }
    return wraps;
  }

  function position(index: number, widest: number, lo: number, hi: number, at: number) {
    if (index === 0 || index === last) {
      if (at - widest / 2 < lo) return { anchor: "start", x: lo } as const;
      if (at + widest / 2 > hi) return { anchor: "end", x: hi } as const;
    }
    return { anchor: "middle", x: at } as const;
  }

  function place(index: number, wrapped: Wrap, lo = 0, hi = width, at = x(index)) {
    const { lines, widths, widest } = wrapped;
    const point = x(index);
    const preferred = position(index, widest, 0, width, point);
    const pos = lo === 0 && hi === width && at === point ? preferred : position(index, widest, lo, hi, at);
    const { anchor, x: labelX } = pos;
    function bounds(w: number) {
      if (anchor === "start") return { left: labelX, right: labelX + w };
      if (anchor === "end") return { left: labelX - w, right: labelX };
      return { left: labelX - w / 2, right: labelX + w / 2 };
    }
    const label = { index, lines, ...pos, rows: widths.map(bounds), ...bounds(widest) };
    return {
      label,
      wrapped,
      overflow: Number(wrapped.overflow),
      split: Number(wrapped.split),
      displaced: Number(point < label.left || point > label.right),
      offCentre: Number(anchor !== preferred.anchor || labelX !== preferred.x),
    };
  }
  type Placement = ReturnType<typeof place>;
  type Label = Placement["label"];

  const middle = labels.slice(1, last).map((text, i) => {
    const index = i + 1;
    const point = x(index);
    const limit = Math.min(width, 2 * Math.min(point, width - point));
    const initial = wrap(index, limit);
    const preferred = place(index, initial).label;
    const alternatives: Label[] = [];
    let nextLimit = initial.widest - 0.001;
    let longestWordWidth: number | undefined;
    let narrowest: Label | undefined;

    return (end: Label, kept: Label[]) => {
      const clear = (rows: LabelRow[]) =>
        !rowsCollide(rows, end.rows) && !kept.some((other) => rowsCollide(rows, other.rows));
      const fits = (label: Label) => label.left >= 0 && label.right <= width && clear(label.rows);
      if (fits(preferred)) return preferred;
      if (initial.lines.length === 1 || initial.split || initial.overflow) return undefined;

      if (longestWordWidth === undefined) {
        const words = text.trim().split(/\s+/u);
        longestWordWidth = Math.max(...words.map((word) => measure(word, "label")));
      }
      if (initial.widest === longestWordWidth) return undefined;
      narrowest ??= place(index, wrap(index, longestWordWidth)).label;
      // Every wider first row contains this centred first row.
      if (!clear(narrowest.rows.slice(0, 1))) return undefined;

      const cached = alternatives.find(fits);
      if (cached) return cached;
      while (nextLimit > 0 && nextLimit >= longestWordWidth) {
        let label: Label = narrowest;
        let widest: number = longestWordWidth;
        if (nextLimit > longestWordWidth) {
          const wrapped = wrap(index, nextLimit);
          widest = wrapped.widest;
          if (widest !== longestWordWidth) label = place(index, wrapped).label;
        }
        nextLimit = widest - 0.001;
        alternatives.push(label);
        if (fits(label)) return label;
      }
      return undefined;
    };
  });

  type Candidate = {
    first: Placement["label"];
    end: Placement["label"];
    overflow: number;
    split: number;
    displaced: number;
    offCentre: number;
  };
  const finalists: Candidate[] = [];
  function consider(a: Placement, b: Placement) {
    const overflow = a.overflow + b.overflow;
    const split = a.split + b.split;
    const displaced = a.displaced + b.displaced;
    const offCentre = a.offCentre + b.offCentre;
    const best = finalists[0];
    const order = best
      ? overflow - best.overflow || split - best.split || displaced - best.displaced || offCentre - best.offCentre
      : -1;
    if (order < 0) finalists.length = 0;
    if (order <= 0) finalists.push({ first: a.label, end: b.label, overflow, split, displaced, offCentre });
  }

  function pickFinalist() {
    let bestKept: Placement["label"][] = [];
    let fewestLines = Infinity;
    for (const { first, end } of finalists) {
      const kept = [first];
      for (const firstFit of middle) {
        const label = firstFit(end, kept);
        if (label) kept.push(label);
      }
      kept.push(end);
      const lines = first.lines.length + end.lines.length;
      if (kept.length > bestKept.length || (kept.length === bestKept.length && lines < fewestLines)) {
        bestKept = kept;
        fewestLines = lines;
      }
    }
    return bestKept;
  }

  function inSlot(index: number, lo: number, hi: number) {
    return place(index, wrap(index, hi - lo), lo, hi);
  }

  function considerClear(a: Placement, b: Placement) {
    if (rowsCollide(a.label.rows, b.label.rows)) return false;
    consider(a, b);
    return true;
  }

  function considerSlots(a: Placement, b: Placement) {
    consider(a, b);
    const first = a.offCentre ? place(0, a.wrapped) : undefined;
    const end = b.offCentre ? place(last, b.wrapped) : undefined;
    if (first) considerClear(first, b);
    if (end) considerClear(a, end);
    if (first && end) considerClear(first, end);
  }

  const firstWrap = wrap(0, width);
  const endWrap = wrap(last, width);
  const naturalFirst = place(0, firstWrap);
  const naturalEnd = place(last, endWrap);
  considerClear(naturalFirst, naturalEnd);
  const boundaries = new Set([(x(0) + x(last)) / 2, naturalFirst.label.right + 4, naturalEnd.label.left - 4]);
  for (const s of boundaries) {
    if (s - 4 > 0 && s + 4 < width) considerSlots(inSlot(0, 0, s - 4), inSlot(last, s + 4, width));
  }
  if (!finalists.length) consider(naturalFirst, naturalEnd);

  function edgePlacements(index: number, wrapped: Wrap, preferred = place(index, wrapped)) {
    const placements = [preferred];
    const edge = index === 0 ? 0 : width;
    if (preferred.label.x !== edge) placements.push(place(index, wrapped, 0, width, edge));
    return placements;
  }

  function considerPair(starts: Placement[], ends: Placement[]) {
    let found = false;
    for (const end of ends) {
      for (const first of starts) {
        if (considerClear(first, end)) found = true;
      }
    }
    return found;
  }

  if (finalists[0]?.split) {
    const starts = wholeWordWraps(0, firstWrap);
    const ends = wholeWordWraps(last, endWrap);
    const endPlacements = ends.map((b) => edgePlacements(last, b, b === endWrap ? naturalEnd : undefined));
    let foundPair = false;
    for (const a of starts) {
      const placements = edgePlacements(0, a, a === firstWrap ? naturalFirst : undefined);
      for (const others of endPlacements) {
        if (considerPair(placements, others)) foundPair = true;
      }
    }
    if (!foundPair) {
      const pair = wholeWordPair(labels[0] as string, labels[last] as string, width, measure);
      if (pair) {
        foundPair = considerPair(edgePlacements(0, fromRows(pair[0])), edgePlacements(last, fromRows(pair[1])));
      }
    }
    if (!foundPair) {
      for (const wrapped of starts) {
        const lo = wrapped.widest + 8;
        if (lo < width) considerSlots(place(0, wrapped, 0, wrapped.widest), inSlot(last, lo, width));
      }
      for (const wrapped of ends) {
        const lo = width - wrapped.widest;
        const hi = lo - 8;
        if (hi > 0) considerSlots(inSlot(0, 0, hi), place(last, wrapped, lo));
      }
    }
  }

  return pickFinalist();
}

export function layoutLine(spec: Spec<"line">, availableWidth: number, measure: MeasureText = estimateTextWidth) {
  const { axisMax, ticks, fractionDigits } = niceScale(maximum(spec));
  const y = (n: number) => 7 + (1 - n / axisMax) * 140;
  const grid = ticks.map((tick) => ({ y: y(tick), text: formatChartTick(tick, fractionDigits, spec.unit) }));
  const left = reserve(
    grid.map(({ text }) => text),
    measure,
  );
  const ends = spec.series.map((series) => y(lastValue(series))).sort((a, b) => a - b);
  const showEndValues = ends.every((end, i) => i === 0 || end - (ends[i - 1] as number) >= 14);
  const endReserve = showEndValues
    ? reserve(
        spec.series.map((s) => formatChartLabel(lastValue(s), spec.unit)),
        measure,
      )
    : 6;
  // Long units on both axes can leave no plot space on a phone. The figure scrolls horizontally.
  const width = Math.max(availableWidth, left + 32 + endReserve);
  const right = width - endReserve;
  const x = (i: number) => left + ((right - left) * i) / (spec.labels.length - 1);
  const labels = lineLabels(spec.labels, x, width, measure);
  return {
    width,
    height: 170 + 16 * (Math.max(...labels.map((label) => label.lines.length)) - 1),
    left,
    right,
    tickX: left - 8,
    grid,
    labels,
    showEndValues,
    lines: spec.series.map((series) => seriesLine(spec, series, x, y)),
  };
}

export function layoutSparklines(
  spec: Spec<"sparkline">,
  availableWidth: number,
  measure: MeasureText = estimateTextWidth,
) {
  const gutter = reserve(
    spec.series.map((s) => formatChartLabel(lastValue(s), spec.unit)),
    measure,
  );
  // When the value gutter leaves too little plot space, the figure scrolls horizontally.
  const width = Math.max(availableWidth, gutter + 34);
  const right = width - gutter;
  let top = 0;
  const rows = spec.series.map((series) => {
    const heading = labelLines(series.name, width, top + 13, measure, "heading");
    const plotTop = top + heading.length * 16 + 6;
    const min = Math.min(...series.values);
    const max = Math.max(...series.values);
    const x = (i: number) => 2 + ((right - 2) * i) / (series.values.length - 1);
    const y = (n: number) => plotTop + (min === max ? 0.5 : (max - n) / (max - min)) * 32;
    const line = seriesLine(spec, series, x, y);
    top = plotTop + 32 + 6 + 8;
    return { heading, line };
  });
  return { width, height: top - 8, rows };
}
