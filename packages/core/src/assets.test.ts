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

test.each(["specs/", ""])("a late base href of %j skips anchor links but still visits asset attributes", (base) => {
  const take = vi.fn((href: string) => href === "linked.pdf");
  const skip = vi.fn();
  const refs = htmlAssetReferences(
    `<a href="guide.pdf"></a><link href="linked.pdf"><img src="cover.png">
     <area href="before.pdf"><base href="${base}"><svg><a xlink:href="after.pdf"/></svg>`,
    take,
    skip,
  );
  expect(refs).toEqual(["cover.png"]);
  expect(take.mock.calls.flat()).toEqual(["linked.pdf", "cover.png"]);
  expect(skip.mock.calls.flat()).toEqual(["guide.pdf", "before.pdf", "after.pdf"]);
});
