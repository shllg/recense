import { act, cleanup, fireEvent, render, renderHook, within } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { ChartBlock } from "./ChartBlock.tsx";
import { estimateTextWidth } from "./chart-layout.ts";
import { chartTextMeasure } from "./chart-text.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const bar = {
  type: "bar",
  title: "Search time",
  unit: "ms",
  labels: ["Cold start", "Warm cache"],
  series: [
    { name: "Before", values: [420, 95] },
    { name: "After", values: [180, 40] },
  ],
};
const plotCases = [
  ["bar", "layoutBars"],
  ["line", "layoutLine"],
  ["sparkline", "layoutSparklines"],
] as const;

test("draws two grouped bars per label, names their series and exposes the data as a table", () => {
  vi.stubGlobal("ResizeObserver", undefined);
  const { container, getByRole, getByText } = render(<ChartBlock source={JSON.stringify(bar)} />);
  expect(container.querySelector("svg")?.getAttribute("width")).toBe("480");
  expect(container.querySelector("figcaption")?.textContent).toBe("Search time");
  expect(
    within(getByRole("list"))
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual(["Before", "After"]);
  expect(Array.from(container.querySelectorAll("svg path"), (path) => path.getAttribute("class"))).toEqual([
    "em-chart-s1",
    "em-chart-s2",
    "em-chart-s1",
    "em-chart-s2",
  ]);
  expect(Array.from(container.querySelectorAll("svg path title"), (title) => title.textContent)).toEqual([
    "Cold start · Before: 420 ms",
    "Cold start · After: 180 ms",
    "Warm cache · Before: 95 ms",
    "Warm cache · After: 40 ms",
  ]);
  expect(Array.from(container.querySelectorAll("svg text"), (el) => el.textContent)).toEqual([
    "Cold start",
    "420 ms",
    "180 ms",
    "Warm cache",
    "95 ms",
    "40 ms",
  ]);
  fireEvent.click(getByText("Data"));
  const table = within(getByRole("table"));
  expect(table.getAllByRole("columnheader").map((el) => el.textContent)).toEqual(["Label", "Before", "After"]);
  expect(table.getAllByRole("rowheader").map((el) => el.textContent)).toEqual(bar.labels);
  expect(table.getAllByRole("cell").map((el) => el.textContent)).toEqual(["420 ms", "180 ms", "95 ms", "40 ms"]);
});

test.each(["bar", "line", "sparkline"])("shows exact %s values in the Data table and tooltips", (type) => {
  const source = JSON.stringify({ ...bar, type, series: [{ name: "Search", values: [12341, 12349] }] });
  const { container, getByRole, getByText } = render(<ChartBlock source={source} />);
  fireEvent.click(getByText("Data"));
  expect(
    within(getByRole("table"))
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["12,341 ms", "12,349 ms"]);
  const titles = container.querySelectorAll(type === "bar" ? "path title" : "circle title");
  expect(Array.from(titles, (title) => title.textContent)).toEqual([
    "Cold start · Search: 12,341 ms",
    "Warm cache · Search: 12,349 ms",
  ]);
});

test.each(["line", "sparkline"])("draws a %s with a tooltip at every point", (type) => {
  const source = JSON.stringify({ ...bar, type, labels: type === "line" ? bar.labels : undefined });
  const { container } = render(<ChartBlock source={source} />);
  expect(container.querySelectorAll("polyline")).toHaveLength(2);
  expect(container.querySelectorAll("circle title")).toHaveLength(4);
  expect(container.querySelectorAll("ul")).toHaveLength(type === "line" ? 1 : 0);
  expect(container.querySelector("th")?.textContent).toBe(type === "line" ? "Label" : "#");
  expect(container.querySelector("circle title")?.textContent).toBe(
    `${type === "line" ? "Cold start" : "1"} · Before: 420 ms`,
  );
});

test.each(["bar", "line", "sparkline"])("only ASCII digits in %s ticks and values get tabular figures", (type) => {
  const unit = "--------";
  const spec = { type, unit, labels: ["1", "2"], series: [{ name: "Count", values: [0, 10] }] };
  const { container } = render(<ChartBlock source={JSON.stringify(spec)} />);
  for (const [selector, numbers] of [
    ["text.em-chart-axis", type === "line" ? [0, 2, 4, 6, 8, 10] : []],
    ["text.em-chart-value", type === "bar" ? [0, 10] : [10]],
  ] as const) {
    const texts = container.querySelectorAll(selector);
    expect(Array.from(texts, (el) => el.textContent)).toEqual(numbers.map((n) => `${n} ${unit}`));
    for (const [i, el] of texts.entries()) {
      const digits = el.querySelectorAll("tspan.em-chart-digits");
      expect(Array.from(digits, (span) => span.textContent)).toEqual([String(numbers[i])]);
    }
  }
  if (type === "line") {
    expect(Array.from(container.querySelectorAll("text.em-chart-label"), (el) => el.textContent)).toEqual(spec.labels);
    expect(container.querySelector("text.em-chart-label .em-chart-digits")).toBeNull();
  }
});

test("an invalid source is exact text in a code block", () => {
  const source = '{"type":"line","unit":"<img onerror=bad()>"}\n';
  const { container } = render(<ChartBlock source={source} />);
  expect(container.querySelector("pre code")?.textContent).toBe(source);
  expect(container.querySelector("img, svg")).toBeNull();
});

test.each(["bar", "line", "sparkline"])("%s renders hostile strings only as text", (type) => {
  const fields = {
    title: "<script>alert(1)</script>",
    labels: ["<img src=x onerror=alert(1)>", "javascript:alert(1)"],
    series: [{ name: "<svg onload=alert(1)>", values: [1, 2] }],
    unit: "<x>",
  };
  const { container } = render(<ChartBlock source={JSON.stringify({ type, ...fields })} />);
  for (const text of [fields.title, ...fields.labels, fields.series[0]?.name, fields.unit])
    expect(container.textContent).toContain(text);
  expect(container.querySelectorAll("svg")).toHaveLength(1);
  expect(container.querySelector("script, img, svg svg, x")).toBeNull();
  for (const el of container.querySelectorAll("*")) {
    for (const attr of el.attributes) {
      expect(attr.name).not.toMatch(/^on/i);
      expect(attr.value).not.toMatch(/<|javascript:/i);
    }
  }
});

function observeChartSize() {
  const resizes: ((width: number) => void)[] = [];
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: (entries: { contentRect: { width: number } }[]) => void) {
        resizes.push((width) => callback([{ contentRect: { width } }]));
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  return { resizeTo: (width: number, chart = 0) => act(() => resizes[chart]?.(width)), disconnect };
}

test("uses the observed content width and disconnects when a chart becomes code", () => {
  const { resizeTo, disconnect } = observeChartSize();
  const { container, rerender } = render(<ChartBlock source={JSON.stringify(bar)} />);
  const svg = container.querySelector("svg");
  for (const [width, expected] of [
    [0, 480],
    [315, 315],
    [1200, 960],
    [75, 200],
  ] as const) {
    resizeTo(width);
    expect(svg?.getAttribute("width")).toBe(String(expected));
  }
  rerender(<ChartBlock source="broken" />);
  expect(disconnect).toHaveBeenCalled();
});

test("a 200 px line chart anchors its long first and last x labels inward", () => {
  const { resizeTo } = observeChartSize();
  const spec = {
    type: "line",
    labels: ["North station morning service", "South station evening service"],
    series: [{ name: "Count", values: [0, 100] }],
  };
  const { container } = render(<ChartBlock source={JSON.stringify(spec)} />);
  resizeTo(200);
  expect(container.querySelector("svg")?.getAttribute("width")).toBe("200");
  const ticks = container.querySelectorAll("text.em-chart-axis");
  expect(Array.from(ticks, (tick) => tick.textContent)).toEqual(["0", "20", "40", "60", "80", "100"]);
  const firstLines = container.querySelectorAll("text.em-chart-label tspan[y='166']");
  expect(Array.from(firstLines, (line) => line.parentElement?.getAttribute("text-anchor"))).toEqual(["start", "end"]);
  expect(Array.from(firstLines, (line) => line.getAttribute("x"))).toEqual(["0", "200"]);
});

test("a 200 px figure renders a wider bar SVG when its measured values need the space", async () => {
  vi.resetModules();
  const { ChartBlock } = await import("./ChartBlock.tsx");
  const { resizeTo } = observeChartSize();
  const dash = "\u{2E3B}";
  const context = {
    font: "",
    measureText: (text: string) => ({
      width: Array.from(text).reduce((sum, glyph) => sum + (glyph === dash ? 29.5 : 7), 0),
    }),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const spec = { ...bar, unit: dash.repeat(8), series: [{ name: "Count", values: [0, 1e12] }] };
  const { container } = render(<ChartBlock source={JSON.stringify(spec)} />);
  const svg = container.querySelector("svg");
  expect(svg?.getAttribute("width")).toBe("480");
  resizeTo(200);
  const width = Number(svg?.getAttribute("width"));
  expect(width).toBeGreaterThan(200);
  expect(width).toBeLessThan(480);
});

test.each(plotCases)("a %s font reread with equal inputs reuses its layout and adds no commit", async (type, name) => {
  vi.resetModules();
  const layout = vi.spyOn(await import("./chart-layout.ts"), name);
  const readFont = vi.spyOn(await import("./chart-text.ts"), "readChartFont");
  readFont.mockImplementation(() => ({ family: "serif", digit: 7.2 }));
  const { ChartBlock } = await import("./ChartBlock.tsx");
  const { resizeTo } = observeChartSize();
  const commits = vi.fn();
  render(
    <Profiler id="chart" onRender={commits}>
      <ChartBlock source={JSON.stringify({ ...bar, type })} />
    </Profiler>,
  );
  expect(layout).toHaveBeenCalled();
  // Visible and hidden figures both use 480 px here. Only visibility changes.
  for (const width of [480, 0, 480]) {
    layout.mockClear();
    readFont.mockClear();
    commits.mockClear();
    resizeTo(width);
    expect(readFont).toHaveBeenCalledTimes(1);
    expect(commits).toHaveBeenCalledTimes(1);
    expect(layout).not.toHaveBeenCalled();
  }
});

test.each(plotCases)("a parent render with equal %s source reuses its layout", async (type, name) => {
  vi.resetModules();
  const layout = vi.spyOn(await import("./chart-layout.ts"), name);
  const { ChartBlock } = await import("./ChartBlock.tsx");
  const spec = { ...bar, type };
  const { rerender } = render(<ChartBlock source={JSON.stringify(spec)} />);
  expect(layout).toHaveBeenCalled();
  layout.mockClear();
  rerender(<ChartBlock source={JSON.stringify(spec)} />);
  expect(layout).not.toHaveBeenCalled();
});

test("a folded and a visible figure each reuse their layout on a parent render", async () => {
  vi.resetModules();
  const layout = await import("./chart-layout.ts");
  const folded = vi.spyOn(layout, "layoutBars");
  const visible = vi.spyOn(layout, "layoutLine");
  const { ChartBlock } = await import("./ChartBlock.tsx");
  const { resizeTo } = observeChartSize();
  const probe = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect());
  const context = { font: "", measureText: (text: string) => ({ width: text.length * 4 }) };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const charts = () => (
    <>
      <ChartBlock source={JSON.stringify(bar)} />
      <ChartBlock source={JSON.stringify({ ...bar, type: "line" })} />
    </>
  );
  const { rerender } = render(charts());
  resizeTo(0);
  probe.mockReturnValue(new DOMRect(0, 0, 72, 12));
  resizeTo(320, 1);
  expect(folded.mock.lastCall?.[2]?.("0", "axis")).toBe(4);
  expect(visible.mock.lastCall?.[2]?.("0", "axis")).toBeCloseTo(7.2);
  folded.mockClear();
  visible.mockClear();
  rerender(charts());
  expect(folded).not.toHaveBeenCalled();
  expect(visible).not.toHaveBeenCalled();
});

test("chart text uses the estimate when a canvas context is unavailable", () => {
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  expect(chartTextMeasure("sans-serif", 0, 1)).toBe(estimateTextWidth);
  getContext.mockImplementation(() => {
    throw new Error("Unavailable canvas");
  });
  expect(chartTextMeasure("sans-serif", 0, 2)).toBe(estimateTextWidth);
});

test("reads the tabular digit advance from a temporary probe in the figure", async () => {
  vi.resetModules();
  const { readChartFont } = await import("./chart-text.ts");
  const figure = document.createElement("figure");
  figure.style.fontFamily = "serif";
  document.body.append(figure);
  try {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      expect(figure.querySelector("span.em-chart-probe")).toBe(this);
      expect(this.getAttribute("aria-hidden")).toBe("true");
      expect(this.textContent).toBe("0123456789");
      return new DOMRect(0, 0, 72, 12);
    });
    expect(readChartFont(figure, 1)).toEqual({ family: "serif", digit: 7.2 });
    expect(figure.children).toHaveLength(0);
  } finally {
    figure.remove();
  }
});

test("a figure first measured while hidden probes again when it gains content width", async () => {
  vi.resetModules();
  const { ChartBlock } = await import("./ChartBlock.tsx");
  const { resizeTo } = observeChartSize();
  const probe = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect());
  const context = { font: "", measureText: (text: string) => ({ width: text.length * 4 }) };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const spec = {
    type: "line",
    labels: ["1".repeat(16), "1".repeat(16)],
    series: [{ name: "Count", values: [0, 10] }],
  };
  const { container } = render(<ChartBlock source={JSON.stringify(spec)} />);
  resizeTo(0);
  expect(probe).toHaveBeenCalledTimes(1);
  const firstPointX = () => Number(container.querySelector("circle")?.getAttribute("cx"));
  expect(firstPointX()).toBe(2 * 4 + 8);

  probe.mockReturnValue(new DOMRect(0, 0, 72, 12));
  resizeTo(200);
  expect(probe).toHaveBeenCalledTimes(2);
  expect(firstPointX()).toBeCloseTo(2 * 7.2 + 8);
  expect(container.querySelector("svg")?.getAttribute("width")).toBe("200");
});

test("figures share a positive digit width per font family and font-load generation", async () => {
  vi.resetModules();
  const { readChartFont } = await import("./chart-text.ts");
  const first = document.createElement("figure");
  const second = document.createElement("figure");
  first.style.fontFamily = "serif";
  second.style.fontFamily = "serif";
  document.body.append(first, second);
  try {
    const probe = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValueOnce(new DOMRect())
      .mockReturnValue(new DOMRect(0, 0, 72, 12));
    expect(readChartFont(first, 1).digit).toBe(0);
    expect(readChartFont(second, 1).digit).toBe(7.2);
    expect(readChartFont(first, 1).digit).toBe(7.2);
    expect(probe).toHaveBeenCalledTimes(2);

    probe.mockReturnValue(new DOMRect(0, 0, 80, 12));
    expect(readChartFont(first, 2).digit).toBe(8);
    expect(readChartFont(second, 2).digit).toBe(8);
    expect(probe).toHaveBeenCalledTimes(3);

    second.style.fontFamily = "sans-serif";
    probe.mockReturnValue(new DOMRect(0, 0, 75, 12));
    expect(readChartFont(second, 2)).toEqual({ family: "sans-serif", digit: 7.5 });
    expect(readChartFont(first, 2).digit).toBe(8);
    expect(probe).toHaveBeenCalledTimes(4);
  } finally {
    first.remove();
    second.remove();
  }
});

test("chart text reuses each digit measure until the font generation changes", async () => {
  vi.resetModules();
  const { chartTextMeasure } = await import("./chart-text.ts");
  const context = { font: "", measureText: (text: string) => ({ width: text.length * 4 }) };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const folded = chartTextMeasure("serif", 0, 1);
  const visible = chartTextMeasure("serif", 7.2, 1);
  expect(visible).not.toBe(folded);
  expect(chartTextMeasure("serif", 0, 1)).toBe(folded);
  expect(chartTextMeasure("serif", 0, 2)).not.toBe(folded);
});

test("chart text measures with the selected font and tabular axis digits", async () => {
  // Keep the stubbed context in a separate module instance from the rendered charts.
  vi.resetModules();
  const { chartTextMeasure } = await import("./chart-text.ts");
  const context = {
    font: "",
    measureText: vi.fn((text: string) => {
      const digits = text.match(/[0-9]/g)?.length ?? 0;
      const pairs = text.match(/[0-9](?=[0-9])/g)?.length ?? 0;
      const eights = text.match(/8/g)?.length ?? 0;
      return { width: digits * 8 + eights + (text.length - digits) * 6 - pairs * 0.5 };
    }),
  };
  const getContext = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const measure = chartTextMeasure("serif", 7.2, 1);
  expect(chartTextMeasure("serif", 7.2, 1)).toBe(measure);
  expect(measure("A11111111", "axis")).toBeCloseTo(6 + 8 * 7.2);
  expect(context.measureText).toHaveBeenCalledExactlyOnceWith("A");
  expect(measure("19 ms", "axis")).toBeCloseTo(2 * 7.2 + 3 * 6);
  expect(context.font).toBe("12px serif");
  expect(context.measureText).toHaveBeenLastCalledWith(" ms");
  measure("19 ms", "axis");
  expect(context.measureText).toHaveBeenCalledTimes(2);
  expect(measure("19 ms", "heading")).toBe(33.5);
  expect(context.font).toBe("13px serif");
  expect(context.measureText).toHaveBeenLastCalledWith("19 ms");
  const refreshed = chartTextMeasure("serif", 7.2, 2);
  expect(refreshed).not.toBe(measure);
  expect(refreshed("19 ms", "axis")).toBeCloseTo(2 * 7.2 + 3 * 6);
  expect(context.measureText).toHaveBeenCalledTimes(4);
  context.measureText.mockClear();
  const fallback = chartTextMeasure("serif", 0, 2);
  expect(fallback("19 ms", "axis")).toBe(2 * 9 + 3 * 6);
  expect(context.measureText.mock.calls.flat()).toEqual([..."0123456789", " ms"]);
  expect(fallback("111", "axis")).toBe(3 * 9);
  expect(context.measureText).toHaveBeenCalledTimes(11);
  expect(getContext).toHaveBeenCalledExactlyOnceWith("2d");

  context.measureText.mockClear();
  expect(measure("2026-11-28", "label")).toBe(74.5);
  expect(context.font).toBe("12px serif");
  expect(context.measureText).toHaveBeenCalledExactlyOnceWith("2026-11-28");
  expect(measure("2026-11-28", "axis")).toBeCloseTo(8 * 7.2 + 2 * 6);
});

test("measures a keycap as one canvas grapheme beside a tabular digit", async () => {
  vi.resetModules();
  const { chartTextMeasure } = await import("./chart-text.ts");
  const keycap = "\u{31}\u{FE0F}\u{20E3}";
  const context = { font: "", measureText: vi.fn(() => ({ width: 12.75 })) };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const measure = chartTextMeasure("serif", 7.2, 1);
  expect(measure(`${keycap}2`, "axis")).toBeCloseTo(12.75 + 7.2);
  expect(context.measureText).toHaveBeenCalledExactlyOnceWith(keycap);
});

test("a font load advances the generation while the last chart is unmounted", async () => {
  vi.resetModules();
  const { useChartFontGeneration } = await import("./chart-text.ts");
  const fonts = new EventTarget();
  const original = Object.getOwnPropertyDescriptor(document, "fonts");
  Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
  try {
    const chart = renderHook(useChartFontGeneration);
    const initial = chart.result.current;
    chart.unmount();
    fonts.dispatchEvent(new Event("loadingdone"));
    const remounted = renderHook(useChartFontGeneration);
    expect(remounted.result.current).toBe(initial + 1);
    remounted.unmount();
  } finally {
    if (original) Object.defineProperty(document, "fonts", original);
    else Reflect.deleteProperty(document, "fonts");
  }
});

test("a full width cache releases its old texts when a new text is measured", async () => {
  vi.resetModules();
  const { chartTextMeasure } = await import("./chart-text.ts");
  const context = { font: "", measureText: vi.fn((text: string) => ({ width: text.length * 7 })) };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const measure = chartTextMeasure("serif", 0, 1);
  for (let i = 0; i < 2000; i++) measure(`Label ${i}`, "heading");
  measure("Label 0", "heading");
  expect(context.measureText).toHaveBeenCalledTimes(2000);
  measure("Label 2000", "heading");
  measure("Label 0", "heading");
  expect(context.measureText).toHaveBeenCalledTimes(2002);
  expect(context.measureText).toHaveBeenLastCalledWith("Label 0");
});
