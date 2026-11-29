// @vitest-environment node
import type { ChartSpec } from "@recense/contract";
import { expect, test } from "vitest";
import {
  chartWidth,
  digitRuns,
  estimateTextWidth,
  formatChartExact,
  formatChartLabel,
  labelLines,
  layoutBars,
  layoutLine,
  layoutSparklines,
  type MeasureText,
  niceScale,
} from "./chart-layout.ts";

test.each([
  [0, 0.2, 1],
  [1, 0.2, 1],
  [7, 2, 8],
  [95, 20, 100],
  [420, 100, 500],
  [1234, 250, 1250],
  [1e12, 2e11, 1e12],
])("nice scale for %s", (value, step, axisMax) => {
  const scale = niceScale(value);
  expect(scale.step).toBe(step);
  expect(scale.axisMax).toBe(axisMax);
  expect(scale.ticks.at(-1)).toBe(axisMax);
  expect(scale.ticks.length).toBeGreaterThanOrEqual(4);
  expect(scale.ticks.length).toBeLessThanOrEqual(6);
});

test("zero or missing widths use the fallback, and measured widths stay within bounds", () => {
  expect([0, 150, 320, 1440].map(chartWidth)).toEqual([480, 200, 320, 960]);
});

test("digit runs group ASCII digits and preserve every other grapheme", () => {
  const keycap = "\u{31}\u{FE0F}\u{20E3}";
  for (const [input, expected] of [
    [
      "10 --------",
      [
        { text: "10", digits: true },
        { text: " --------", digits: false },
      ],
    ],
    [
      "1e-7",
      [
        { text: "1", digits: true },
        { text: "e-", digits: false },
        { text: "7", digits: true },
      ],
    ],
    [
      `${keycap}2`,
      [
        { text: keycap, digits: false },
        { text: "2", digits: true },
      ],
    ],
    ["", []],
  ] as const) {
    const runs = digitRuns(input);
    expect(runs).toEqual(expected);
    expect(runs.map(({ text }) => text).join("")).toBe(input);
  }
});

test("label lines collapse whitespace and keep as many whole words as fit", () => {
  expect(labelLines("  one\ttwo\nthree  four  ", 70, 13, estimateTextWidth, "heading")).toEqual([
    { text: "one two", y: 13 },
    { text: "three four", y: 29 },
  ]);
});

test("only an oversized word breaks into chunks, keeping each grapheme intact when it fits", () => {
  const lines = labelLines("to ab\u{1F9D1}\u{200D}\u{1F4BB}cd go", 31, 166, estimateTextWidth, "label");
  expect(lines.map(({ text }) => text)).toEqual(["to", "ab", "🧑‍💻", "cd", "go"]);
});

test("an overwide grapheme breaks only between code points", () => {
  const lines = labelLines("ab\u{1F9D1}\u{200D}\u{1F4BB}cd", 21, 166, estimateTextWidth, "label");
  expect(lines.map(({ text }) => text)).toEqual(["ab", "🧑\u200d", "💻c", "d"]);
});

test("CJK glyphs take the font size in the estimate", () => {
  expect(estimateTextWidth("東京", "axis")).toBe(24);
  expect(estimateTextWidth("\u{6771}\u{4EAC}", "label")).toBe(24);
  expect(estimateTextWidth("東京", "heading")).toBe(26);
  expect(labelLines("\u{6771}\u{4EAC}\u{5927}\u{962A}", 24, 166, estimateTextWidth, "label")).toEqual([
    { text: "東京", y: 166 },
    { text: "大阪", y: 182 },
  ]);
});

test.each([
  [0, "0"],
  [0.001, "0.001"],
  [0.004, "0.004"],
  [0.00123456, "0.00123"],
  [1234.5, "1,234.5"],
  [12341, "12.34K"],
  [12349, "12.35K"],
  [123456, "123.5K"],
  [1e12, "1T"],
] as const)("formats %s as a chart label", (value, expected) => {
  expect(formatChartLabel(value)).toBe(expected);
});

test.each([
  [0.001, "0.001"],
  [12341, "12,341"],
  [12349, "12,349"],
  [1e12, "1,000,000,000,000"],
  [0.1, "0.1"],
  [1e-25, "1e-25"],
] as const)("keeps the exact value of %s", (value, expected) => {
  expect(formatChartExact(value)).toBe(expected);
});

test.each([
  [0.004, ["0", "0.001", "0.002", "0.003", "0.004"]],
  [0.012, ["0", "0.0025", "0.005", "0.0075", "0.01", "0.0125"]],
  [0.3, ["0", "0.1", "0.2", "0.3"]],
  [7, ["0", "2", "4", "6", "8"]],
  [95, ["0", "20", "40", "60", "80", "100"]],
  [1234, ["0", "250", "500", "750", "1,000", "1,250"]],
  [1e12, ["0", "200B", "400B", "600B", "800B", "1T"]],
] as const)("draws distinct exact tick labels for a maximum of %s", (maximum, expected) => {
  const { grid } = layoutLine(
    { type: "line", labels: ["First", "Last"], series: [{ name: "Count", values: [0, maximum] }] },
    480,
  );
  expect(grid.map(({ text }) => text)).toEqual(expected);
});

test.each(["ms", "%"])("appends %s to values and reserves space for the drawn strings", (unit) => {
  const suffix = unit === "%" ? "%" : " ms";
  const spec = { unit, labels: ["First", "Last"], series: [{ name: "Counts", values: [0.004, 12349] }] };
  expect(formatChartExact(12349, unit)).toBe(`12,349${suffix}`);
  const bar = layoutBars({ ...spec, type: "bar" }, 480);
  expect(bar.rows[1]?.bars[0]?.value).toBe(`12.35K${suffix}`);
  expect(bar.barSpace).toBe(480 - `12.35K${suffix}`.length * 7 - 8);
  const line = layoutLine({ ...spec, type: "line" }, 480);
  expect(line.grid[0]?.text).toBe(`0${suffix}`);
  expect(line.left).toBe(Math.max(...line.grid.map(({ text }) => text.length)) * 7 + 8);
  expect(line.right).toBe(bar.barSpace);
  expect(layoutSparklines({ ...spec, type: "sparkline" }, 480).rows[0]?.line.end.x).toBe(bar.barSpace);
});

test("long unit suffixes leave room for the plot on a narrow line chart", () => {
  const spec = {
    type: "line" as const,
    labels: ["First", "Next"],
    unit: "requests",
    series: [{ name: "Rate", values: [0, 0.000012345] }],
  };
  const plot = layoutLine(spec, 200);
  expect(plot.left).toBe(Math.max(...plot.grid.map(({ text }) => text.length)) * 7 + 8);
  expect(plot.right).toBe(plot.width - "0.0000123 requests".length * 7 - 8);
  expect(plot.right).toBeGreaterThan(plot.left);
});

test("line tick and end-value gutters use the supplied measure", () => {
  const spec = { type: "line" as const, labels: ["First", "Last"], series: [{ name: "Count", values: [95, 4] }] };
  const plot = layoutLine(spec, 480, (text) => text.length * 10);
  expect(plot.left).toBe("100".length * 10 + 8);
  expect(plot.width - plot.right).toBe("4".length * 10 + 8);
});

test("wide value gutters leave a 32 px plot for bars and sparklines", () => {
  const dash = "\u{2E3B}";
  const unit = dash.repeat(8);
  const spec = { labels: ["First", "Last"], unit, series: [{ name: "Count", values: [0, 1e12] }] };
  const measure: MeasureText = (text, font) =>
    Array.from(text).reduce((sum, glyph) => sum + (glyph === dash ? 29.5 : estimateTextWidth(glyph, font)), 0);
  const gutter = measure(formatChartLabel(1e12, unit), "axis") + 8;
  const bars = layoutBars({ ...spec, type: "bar" }, 200, measure);
  expect(bars.width).toBeGreaterThanOrEqual(gutter + 32);
  expect(bars.barSpace).toBeGreaterThanOrEqual(32);
  for (const row of bars.rows) {
    for (const bar of row.bars) expect(bar.length).toBeGreaterThanOrEqual(0);
  }

  const sparks = layoutSparklines({ ...spec, type: "sparkline" }, 200, measure);
  for (const { line } of sparks.rows) {
    for (const { x } of line.points) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(sparks.width);
    }
    const first = line.points[0];
    if (!first) throw new Error("Missing sparkline start");
    expect(line.end.x - first.x).toBeGreaterThanOrEqual(32);
    expect(line.valueX + measure(line.value, "axis")).toBeLessThanOrEqual(sparks.width);
  }
});

const series = [
  { name: "A", values: [0, 100] },
  { name: "B", values: [40, 80] },
];
test("grouped bars share a baseline, leave space for values and omit zero-length paths", () => {
  const layout = layoutBars({ type: "bar", labels: ["First", "Last"], series }, 480);
  const bars = layout.rows.flatMap(({ bars }) => bars);
  expect(bars).toHaveLength(4);
  expect(bars[0]).toMatchObject({ path: null, valueX: 6, value: "0" });
  expect(bars[2]?.length).toBe(layout.barSpace);
  expect(layout.barSpace).toBe(480 - 3 * 7 - 8);
});

test("a bar heading wraps at a space", () => {
  const labels = ["North station morning service", "Last"];
  const plot = layoutBars({ type: "bar", labels, series }, 200);
  expect(plot.rows[0]?.heading.map(({ text }) => text)).toEqual(["North station morning", "service"]);
});

test("a short first label centres on its point and extends into the tick column", () => {
  const plot = layoutLine({ type: "line", labels: ["Start", "Finish"], series }, 480);
  const first = plot.labels[0];
  expect(first).toMatchObject({
    index: 0,
    anchor: "middle",
    x: plot.lines[0]?.points[0]?.x,
    lines: [{ text: "Start", y: 166 }],
  });
  expect(first?.left).toBeLessThan(plot.left);
  expect(first?.left).toBeGreaterThanOrEqual(0);
});

function expectRowGaps(labels: ReturnType<typeof layoutLine>["labels"]) {
  for (const [i, label] of labels.entries()) {
    expect(label.rows).toHaveLength(label.lines.length);
    for (const other of labels.slice(i + 1)) {
      for (const [j, row] of label.rows.entries()) {
        const across = other.rows[j];
        if (across) expect(Math.max(across.left - row.right, row.left - across.right)).toBeGreaterThanOrEqual(8);
      }
    }
  }
}

function expectRowsInChart(labels: ReturnType<typeof layoutLine>["labels"], width: number) {
  for (const { rows } of labels) {
    for (const row of rows) {
      expect(row.left).toBeGreaterThanOrEqual(0);
      expect(row.right).toBeLessThanOrEqual(width);
    }
  }
}

test("the last label centres on its point when its rows clear the first label across a slot boundary", () => {
  const labels = ["North station morning service", "Depot north terminal"];
  const spec = { type: "line" as const, labels, unit: "requests", series: [{ name: "Count", values: [0, 10] }] };
  const plot = layoutLine(spec, 296);
  expect(plot.labels.at(-1)).toMatchObject({ anchor: "middle", x: plot.lines[0]?.points[1]?.x });
  expectRowGaps(plot.labels);
  expectRowsInChart(plot.labels, 296);
});

test("an early word break keeps both edge labels whole when greedy wraps collide", () => {
  const labels = ["Internationalization", "old city Interoperability"];
  const plot = layoutLine({ type: "line", labels, series: [{ name: "Count", values: [0, 10] }] }, 200);
  expect(plot.labels.map(({ lines }) => lines.map(({ text }) => text))).toEqual([
    ["Internationalization"],
    ["old", "city Interoperability"],
  ]);
  expectRowGaps(plot.labels);
  expectRowsInChart(plot.labels, 200);
});

test("a long first label can use the spare width beside a short last label", () => {
  const labels = ["Internationalization phase", "Z"];
  const plot = layoutLine({ type: "line", labels, series: [{ name: "Count", values: [0, 10] }] }, 200);
  expect(plot.labels[0]?.lines.map(({ text }) => text).join(" ")).toBe(labels[0]);
  expect(plot.labels[1]?.left).toBeLessThanOrEqual(plot.right);
  expect(plot.labels[1]?.right).toBeGreaterThanOrEqual(plot.right);
  expectRowGaps(plot.labels);
});

test.each([
  ["Interoperability phase", "Terminal area"],
  ["Terminal area", "Interoperability phase"],
])("wraps %s and %s between words on a 200 px chart", (first, last) => {
  const labels = [first, last];
  const plot = layoutLine({ type: "line", labels, series: [{ name: "Count", values: [0, 10] }] }, 200);
  expect(plot.labels.map(({ lines }) => lines.map(({ text }) => text))).toEqual([first.split(" "), last.split(" ")]);
  expectRowGaps(plot.labels);
});

test.each([
  ["Interoperability phase", "phase Interoperability"],
  ["Internationalization a", "of Headquarters"],
])("keeps words whole when %s and %s need different gaps on each row", (first, last) => {
  const labels = [first, last];
  const plot = layoutLine({ type: "line", labels, series: [{ name: "Count", values: [0, 10] }] }, 200);
  expect(plot.labels.map(({ lines }) => lines.map(({ text }) => text).join(" "))).toEqual(labels);
  expectRowGaps(plot.labels);
});

// Every line of a whole-word wrap is a contiguous run of the original words.
function wholeWordRows(label: string, width: number) {
  const words = label.split(" ");
  const limits = new Set<number>();
  for (let start = 0; start < words.length; start++) {
    for (let end = start + 1; end <= words.length; end++) {
      const limit = estimateTextWidth(words.slice(start, end).join(" "), "label");
      if (limit <= width) limits.add(limit);
    }
  }
  const wraps: number[][] = [];
  for (const limit of [...limits].sort((a, b) => b - a)) {
    const lines = labelLines(label, limit, 166, estimateTextWidth, "label");
    if (lines.map(({ text }) => text).join(" ") === label) {
      const widths = lines.map(({ text }) => estimateTextWidth(text, "label"));
      if (widths.every((w) => w <= limit)) wraps.push(widths);
    }
  }
  return wraps;
}

function allWholeWordRows(label: string, width: number) {
  const words = label.trim().split(/\s+/u);
  const wraps: number[][] = [];
  function cut(start: number, rows: number[]) {
    if (start === words.length) {
      wraps.push(rows);
      return;
    }
    for (let end = start + 1; end <= words.length; end++) {
      const run = estimateTextWidth(words.slice(start, end).join(" "), "label");
      if (run <= width) cut(end, [...rows, run]);
    }
  }
  cut(0, []);
  return wraps;
}

function expectPreferredEdges(plot: ReturnType<typeof layoutLine>) {
  const first = plot.labels[0];
  const last = plot.labels.at(-1);
  if (!first || !last) throw new Error("Missing edge label");
  for (const label of [first, last]) {
    const other = label === first ? last : first;
    const point = plot.lines[0]?.points[label.index];
    if (!point) throw new Error("Missing edge point");
    const widths = label.lines.map(({ text }) => estimateTextWidth(text, "label"));
    const half = Math.max(...widths) / 2;
    const anchor = point.x - half < 0 ? "start" : point.x + half > plot.width ? "end" : "middle";
    const x = anchor === "start" ? 0 : anchor === "end" ? plot.width : point.x;
    if (label.anchor === anchor && label.x === x) continue;
    const collides = widths.some((w, i) => {
      const row = other.rows[i];
      const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
      return row && left < row.right + 8 && row.left < left + w + 8;
    });
    expect(collides, JSON.stringify({ label, other, x, anchor })).toBe(true);
  }
}

function expectMiddleLabelWraps(labels: string[], plot: ReturnType<typeof layoutLine>) {
  const last = labels.length - 1;
  for (const [index, text] of labels.entries()) {
    if (index === 0 || index === last) continue;
    const point = plot.lines[0]?.points[index];
    if (!point) throw new Error(`Missing point for label ${index}`);
    const limit = Math.min(plot.width, 2 * Math.min(point.x, plot.width - point.x));
    const lines = labelLines(text, limit, 166, estimateTextWidth, "label");
    const wraps = lines.length === 1 ? [] : wholeWordRows(text, limit);
    if (!wraps.length) {
      wraps.push(lines.map(({ text }) => estimateTextWidth(text, "label")));
    }
    const blockers = plot.labels.filter((label) => label.index < index || label.index === last);
    const expected = wraps
      .map((widths) => widths.map((w) => ({ left: point.x - w / 2, right: point.x + w / 2 })))
      .find((rows) =>
        rows.every(({ left, right }, i) => {
          if (left < 0 || right > plot.width) return false;
          return blockers.every((label) => {
            const other = label.rows[i];
            return !other || other.right + 8 <= left || right + 8 <= other.left;
          });
        }),
      );
    const kept = plot.labels.find((label) => label.index === index);
    expect(kept?.rows, JSON.stringify({ labels, index, width: plot.width })).toEqual(expected);
  }
}

test("edge and middle labels keep the wraps that fit across a seeded range of charts", () => {
  let seed = 288;
  function random(limit: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 0x100000000) * limit);
  }
  const pool = ["a", "of", "end", "phase", "station", "Terminal", "Headquarters", "Interoperability", "x".repeat(30)];
  function label() {
    const words = Array.from({ length: 1 + random(4) }, () => pool[random(pool.length)] as string);
    while (words.join(" ").length > 32) words.pop();
    return words.join(" ");
  }
  for (let i = 0; i < 2000; i++) {
    const first = label();
    const last = label();
    const labels = [first, ...Array.from({ length: random(4) }, label), last];
    const width = 200 + random(121);
    const starts = allWholeWordRows(first, width);
    const ends = allWholeWordRows(last, width);
    const fitsPair = starts.some((a) =>
      ends.some((b) => a.every((w, row) => b[row] === undefined || w + 8 + b[row] <= width)),
    );
    // All words in the pool are ASCII. The other label can wrap down to a single 7 px letter per row.
    const fitsOne = [...starts, ...ends].some((rows) => Math.max(...rows) + 8 + 7 <= width);
    const values = labels.map((_, i) => (10 * i) / (labels.length - 1));
    const plot = layoutLine({ type: "line", labels, series: [{ name: "Count", values }] }, width);
    const edges = plot.labels.filter(({ index }) => index === 0 || index === labels.length - 1);
    const split = edges.filter(({ index, lines }) => lines.map(({ text }) => text).join(" ") !== labels[index]);
    expect(split.length, JSON.stringify({ labels, width })).toBeLessThanOrEqual(fitsPair ? 0 : fitsOne ? 1 : 2);
    expect(edges.map(({ index }) => index)).toEqual([0, labels.length - 1]);
    expectPreferredEdges(plot);
    expectMiddleLabelWraps(labels, plot);
    expectRowsInChart(plot.labels, width);
    expectRowGaps(plot.labels);
  }
});

test("a first label stays centred when it clears the last label across a narrow plot", () => {
  const labels = ["Departure", "Z"];
  const spec = { type: "line" as const, unit: "seconds", labels, series: [{ name: "Time", values: [0, 10] }] };
  const plot = layoutLine(spec, 200);
  expect(plot.labels[0]).toMatchObject({ x: plot.left, anchor: "middle" });
  expectRowGaps(plot.labels);
});

test("a wrapped edge label leaves a middle label on a clear row", () => {
  const labels = ["東京中央市場 大阪中央市場 京都市中央卸売市場", "M", "Z"];
  const plot = layoutLine({ type: "line", labels, series: [{ name: "Count", values: [0, 5, 10] }] }, 230);
  expect(plot.labels.map(({ index }) => index)).toEqual([0, 1, 2]);
  expect(plot.labels[0]?.rows).toEqual([
    { left: 0, right: 72 },
    { left: 0, right: 72 },
    { left: 0, right: 108 },
  ]);
  expectRowGaps(plot.labels);
});

test("colliding edge labels wrap an extra line to keep a middle label visible", () => {
  const labels = ["東京中央市場 大阪中央市場 京都市中央卸売市場", "M", "Z"];
  const plot = layoutLine({ type: "line", labels, series: [{ name: "Count", values: [0, 5, 10] }] }, 282);
  expect(plot.labels.map(({ index }) => index)).toEqual([0, 1, 2]);
  expectRowGaps(plot.labels);
});

test("edge labels made of a single overwide grapheme fit inside the chart and clear each other", () => {
  const emoji = Array(10).fill("😀").join("\u200d");
  const plot = layoutLine({ type: "line", labels: [emoji, emoji], series }, 340);
  expect(plot.labels).toHaveLength(2);
  for (const label of plot.labels) {
    expect(label.lines.map(({ text }) => text).join("")).toBe(emoji);
    for (const row of label.rows) {
      expect(row.left).toBeGreaterThanOrEqual(0);
      expect(row.right).toBeLessThanOrEqual(plot.width);
    }
  }
  expectRowGaps(plot.labels);
});

test.each([
  { labels: ["North station morning service", "South station evening service"], lineCounts: [1, 2] },
  { labels: ["North transatlantic connections", "South transatlantic connections"], lineCounts: [2, 2] },
])("long edge labels anchor inward and wrap between words at phone width: $labels", ({ labels, lineCounts }) => {
  const plot = layoutLine({ type: "line", labels, series }, 340);
  expect(plot.labels[0]).toMatchObject({ index: 0, anchor: "start", x: 0 });
  expect(plot.labels.at(-1)).toMatchObject({ index: 1, anchor: "end", x: 340 });
  expect(plot.labels.map(({ lines }) => lines.length)).toEqual(lineCounts);
  for (const label of plot.labels) {
    expect(label.lines.map(({ text }) => text).join(" ")).toBe(labels[label.index]);
  }
});

test.each([340, 200])("wide glyph labels fit the chart with a measured gap at width %i", (width) => {
  const labels = Array.from({ length: 24 }, (_, i) => `第${i + 1}区`);
  labels[0] = "東京 大阪 京都 神戸";
  labels[23] = "長野 福井";
  const spec = { type: "line" as const, labels, series: [{ name: "Count", values: labels.map((_, i) => i) }] };
  const plot = layoutLine(spec, width);
  expect(plot.labels[0]?.index).toBe(0);
  expect(plot.labels.at(-1)?.index).toBe(23);
  expect(plot.labels.length).toBeGreaterThan(2);
  expectRowGaps(plot.labels);
  for (const label of plot.labels) {
    expect(label.lines.map(({ text }) => text).join(" ")).toBe(labels[label.index]);
    const widest = Math.max(...label.lines.map(({ text }) => estimateTextWidth(text, "label")));
    expect(label.right - label.left).toBeCloseTo(widest);
    expect(label.left).toBeGreaterThanOrEqual(0);
    expect(label.right).toBeLessThanOrEqual(width);
  }
});

test("five short labels all fit on a wide plot", () => {
  const labels = ["Mon", "Tue", "Wed", "Thu", "Fri"];
  const plot = layoutLine({ type: "line", labels, series: [{ name: "Count", values: [3, 1, 4, 2, 5] }] }, 480);
  expect(plot.labels.map(({ index }) => index)).toEqual([0, 1, 2, 3, 4]);
});

test.each(["Interoperability Headquarters", "Interoperability phase complete", `Q1 ${"\u{6771}".repeat(15)}`])(
  "keeps the wrapped middle label %s on a 200 px chart",
  (text) => {
    const labels = ["A", text, "Z"];
    const plot = layoutLine({ type: "line", labels, series: [{ name: "Count", values: [0, 5, 10] }] }, 200);
    expect(plot.labels.map(({ index }) => index)).toEqual([0, 1, 2]);
    const middle = plot.labels[1];
    if (text === "Interoperability Headquarters") {
      expect(middle?.lines.map(({ text }) => text)).toEqual(["Interoperability", "Headquarters"]);
    }
    for (const row of middle?.rows ?? []) {
      expect(row.left).toBeGreaterThanOrEqual(0);
      expect(row.right).toBeLessThanOrEqual(200);
    }
    expectRowGaps(plot.labels);
  },
);

test.each([
  { width: 200, labels: ["A", `Q1 ${"1".repeat(27)}`, "M", "Z"] },
  { width: 330, labels: ["A", "M", `A ${"\u{6771}".repeat(30)}`, "Z"] },
])("keeps middle labels that fit at their centred wrap limit on a $width px chart", ({ width, labels }) => {
  const plot = layoutLine({ type: "line", labels, series: [{ name: "Count", values: [0, 3, 7, 10] }] }, width);
  for (const label of plot.labels) {
    for (const row of label.rows) {
      expect(row.left).toBeGreaterThanOrEqual(0);
      expect(row.right).toBeLessThanOrEqual(width);
    }
  }
  expectRowGaps(plot.labels);
  expectMiddleLabelWraps(labels, plot);
});

test("a narrow plot keeps both edge labels and drops only labels too close to a kept neighbour", () => {
  const labels = Array.from({ length: 24 }, (_, i) => `Day ${i + 1}`);
  const line = layoutLine({ type: "line", labels, series: [{ name: "Counts", values: labels.map((_, i) => i) }] }, 200);
  expect(line.labels[0]?.lines[0]?.text).toBe("Day 1");
  expect(line.labels.at(-1)?.lines[0]?.text).toBe("Day 24");
  expect(line.labels.length).toBeGreaterThan(2);
  expect(line.labels.length).toBeLessThan(labels.length);
  expectMiddleLabelWraps(labels, line);
  expectRowGaps(line.labels);
});

test("a dense 24-point chart thins date labels and keeps each visible date on one line", () => {
  const labels = Array.from({ length: 24 }, (_, i) => `${i + 4} Nov`);
  const values = labels.map((_, i) => i);
  const plot = layoutLine({ type: "line", labels, series: [{ name: "Count", values }] }, 720);
  expect(plot.labels.length).toBeGreaterThan(2);
  expect(plot.labels.length).toBeLessThan(labels.length);
  for (const label of plot.labels) {
    expect(label.lines.map(({ text }) => text)).toEqual([labels[label.index]]);
  }
  expectMiddleLabelWraps(labels, plot);
  expectRowGaps(plot.labels);
});

test("long endpoint labels wrap in their own space on a phone", () => {
  const labels = ["One long label with a long name", "One more long name for the plot"];
  const line = layoutLine({ type: "line", labels, series }, 200);
  expect(line.labels.map((label) => label.lines.map(({ text }) => text).join(" "))).toEqual(labels);
  expect(line.height).toBeGreaterThan(170);
  expectRowGaps(line.labels);
});

test("end labels appear together only when all series ends are far enough apart", () => {
  const spec: Extract<ChartSpec, { type: "line" }> = { type: "line", labels: ["Start", "End"], series };
  expect(layoutLine(spec, 480).showEndValues).toBe(true);
  expect(layoutLine({ ...spec, series: [...series, { name: "C", values: [0, 76] }] }, 480).showEndValues).toBe(false);
  expect(layoutLine({ ...spec, series: [{ name: "Only", values: [0, 0] }] }, 200).showEndValues).toBe(true);
});

test("sparkline rows have independent domains, with a flat line in the middle", () => {
  const { rows } = layoutSparklines(
    {
      type: "sparkline",
      series: [
        { name: "Flat", values: [42, 42] },
        { name: "Rising", values: [1000, 1001] },
      ],
    },
    200,
  );
  expect(rows[0]?.line.points.map(({ y }) => y)).toEqual([rows[0]?.line.end.y, rows[0]?.line.end.y]);
  const rising = rows[1]?.line.points ?? [];
  expect((rising[0]?.y ?? 0) - (rising[1]?.y ?? 0)).toBe(32);
});

test("subnormal values still yield finite chart coordinates", () => {
  const line = layoutLine(
    { type: "line", labels: ["First", "Next"], series: [{ name: "Tiny", values: [0, Number.MIN_VALUE] }] },
    200,
  );
  for (const point of line.lines[0]?.points ?? []) expect(Number.isFinite(point.y)).toBe(true);
});
