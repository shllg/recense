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
export type ChartFont = "axis" | "heading";
export type MeasureText = (text: string, font: ChartFont) => number;
// Font sizes follow .em-chart-axis, .em-chart-value and .em-chart-heading in reading.css.
export const chartFontSize = { axis: 12, heading: 13 } as const;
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
    const graphemes = segmenter ? Array.from(segmenter.segment(word), ({ segment }) => segment) : Array.from(word);
    line = "";
    const pieces = graphemes.flatMap((grapheme) => {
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

export function layoutBars(spec: Spec<"bar">, width: number, measure: MeasureText = estimateTextWidth) {
  const { axisMax } = niceScale(maximum(spec));
  const formatted = spec.series.flatMap(({ values }) => values.map((n) => formatChartLabel(n, spec.unit)));
  const barSpace = width - reserve(formatted, measure);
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
  return { rows, barSpace, baselineTop: rows[0]?.barTop ?? 0, height: top - 14 };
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

function lineLabels(labels: string[], x: (i: number) => number, width: number, measure: MeasureText) {
  const last = labels.length - 1;
  function place(index: number, lo = 0, hi = width) {
    const edge = index === 0 || index === last;
    const lines = labelLines(labels[index] as string, edge ? hi - lo : Number.POSITIVE_INFINITY, 166, measure, "axis");
    const widths = lines.map(({ text }) => measure(text, "axis"));
    const widest = Math.max(...widths);
    let at = x(index);
    let anchor: "start" | "end" | "middle" = "middle";
    if (edge) {
      if (at - widest / 2 < lo) {
        anchor = "start";
        at = lo;
      } else if (at + widest / 2 > hi) {
        anchor = "end";
        at = hi;
      }
    }
    function bounds(w: number) {
      if (anchor === "start") return { left: at, right: at + w };
      if (anchor === "end") return { left: at - w, right: at };
      return { left: at - w / 2, right: at + w / 2 };
    }
    return { index, lines, anchor, x: at, rows: widths.map(bounds), ...bounds(widest) };
  }

  const middle = labels
    .slice(1, last)
    .map((_, i) => place(i + 1))
    .filter(({ left, right }) => left >= 0 && right <= width);
  function layout(firstHi: number, endLo: number) {
    const first = place(0, 0, firstHi);
    const end = place(last, endLo, width);
    const kept = [first];
    for (const label of middle) {
      if (!rowsCollide(label.rows, end.rows) && !kept.some((other) => rowsCollide(label.rows, other.rows))) {
        kept.push(label);
      }
    }
    kept.push(end);
    let overflow = 0;
    let split = 0;
    let displaced = 0;
    for (const { index, lines, left, right } of [first, end]) {
      const span = index === 0 ? firstHi : width - endLo;
      if (lines.some(({ text }) => measure(text, "axis") > span)) overflow++;
      const original = (labels[index] as string).trim().replace(/\s+/gu, " ");
      if (lines.map(({ text }) => text).join(" ") !== original) split++;
      const point = x(index);
      if (point < left || point > right) displaced++;
    }
    return { first, end, kept, overflow, split, displaced, lines: first.lines.length + end.lines.length };
  }

  const natural = layout(width, 0);
  let best = rowsCollide(natural.first.rows, natural.end.rows) ? undefined : natural;
  const boundaries = new Set<number>();
  function considerBoundary(s: number) {
    if (!(s - 4 > 0 && s + 4 < width) || boundaries.has(s)) return;
    boundaries.add(s);
    const candidate = layout(s - 4, s + 4);
    const order = best
      ? candidate.overflow - best.overflow ||
        candidate.split - best.split ||
        candidate.displaced - best.displaced ||
        best.kept.length - candidate.kept.length ||
        candidate.lines - best.lines
      : -1;
    if (order < 0) best = candidate;
  }
  for (const s of [(x(0) + x(last)) / 2, natural.first.right + 4, natural.end.left - 4]) considerBoundary(s);

  if (best && best.split > 0) {
    for (const index of [0, last]) {
      const words = (labels[index] as string).trim().split(/\s+/u);
      const longest = Math.max(...words.map((word) => measure(word, "axis")));
      for (let i = 0; i < words.length; i++) {
        for (let j = i; j < words.length; j++) {
          const runWidth = measure(words.slice(i, j + 1).join(" "), "axis");
          if (runWidth >= longest) considerBoundary(index === 0 ? runWidth + 4 : width - runWidth - 4);
        }
      }
    }
  }
  return best?.kept ?? natural.kept;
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

export function layoutSparklines(spec: Spec<"sparkline">, width: number, measure: MeasureText = estimateTextWidth) {
  const right =
    width -
    reserve(
      spec.series.map((s) => formatChartLabel(lastValue(s), spec.unit)),
      measure,
    );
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
  return { height: top - 8, rows };
}
