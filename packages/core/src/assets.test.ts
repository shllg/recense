import { expect, test, vi } from "vitest";
import { htmlAssetReferences } from "./assets.ts";

test("resource discovery follows HTML a and area links and SVG a links in their own namespaces", () => {
  const take = vi.fn(() => false);
  const refs = htmlAssetReferences(
    `<base target="_blank"><body>
      <a href="plan.pdf"></a><map><area href="map.pdf"></map>
      <svg><a xlink:href="drawing.pdf"/><a xlink:href="shadowed.pdf" href="first.pdf"/>
        <a href="" xlink:href="also-shadowed.pdf"/><area href="svg-area.pdf"/>
        <base href="svg-base/"/><foreignObject><area href="inside.pdf"></foreignObject></svg>
      <math><a href="math.pdf"></a></math><a xlink:href="html-xlink.pdf"></a>
      <template><base href="inert/"><a href="inert.pdf"></a></template>`,
    take,
  );
  expect(refs).toEqual([]);
  expect(take.mock.calls.flat()).toEqual(["plan.pdf", "map.pdf", "drawing.pdf", "first.pdf", "", "inside.pdf"]);
});

test.each(["specs/", ""])("a late base href of %j skips PDFs in both links and asset attributes", (base) => {
  const take = vi.fn(() => true);
  const skip = vi.fn((href: string) => href.endsWith(".pdf"));
  const refs = htmlAssetReferences(
    `<a href="guide.pdf"></a><link href="linked.pdf"><img src="cover.png">
     <area href="before.pdf"><base href="${base}"><svg><a xlink:href="after.pdf"/></svg>`,
    take,
    skip,
  );
  expect(refs).toEqual(["cover.png"]);
  expect(take.mock.calls).toEqual([]);
  expect(skip.mock.calls.flat()).toEqual(["guide.pdf", "before.pdf", "after.pdf", "linked.pdf", "cover.png"]);
});

test.each([
  {
    name: "MathML integration points contain HTML links",
    html: '<math><annotation-xml encoding="text/html"><a href="x.pdf"></a></annotation-xml><mtext><a href="y.pdf"></a></mtext></math>',
    taken: ["x.pdf", "y.pdf"],
    skipped: [],
  },
  {
    name: "an SVG description can contain the document base",
    html: '<svg><desc><base href="specs/"></desc></svg><a href="guide.pdf">',
    taken: [],
    skipped: ["guide.pdf"],
  },
  {
    name: "noscript contains text when the bridge can run",
    html: '<noscript><base href="specs/"></noscript><a href="v.pdf">',
    taken: ["v.pdf"],
    skipped: [],
  },
  {
    name: "an unqualified xlinkhref is not an SVG link",
    html: '<svg><a xlinkhref="z.pdf"/></svg>',
    taken: [],
    skipped: [],
  },
  {
    name: "open shadow links count and their base stays in the shadow tree",
    html: `<div><template shadowrootmode="OpEn"><base href="shadow/"><a href="w.pdf"></a>
      <div><template shadowrootmode="closed"><a href="closed.pdf"></a></template></div>
      <template><a href="inert.pdf"></a></template></template></div>`,
    taken: ["w.pdf"],
    skipped: [],
  },
])("$name", ({ html, taken, skipped }) => {
  const take = vi.fn((_href: string) => true);
  const skip = vi.fn((_href: string) => true);
  expect(htmlAssetReferences(html, take, skip)).toEqual([]);
  expect(take.mock.calls.flat()).toEqual(taken);
  expect(skip.mock.calls.flat()).toEqual(skipped);
});
