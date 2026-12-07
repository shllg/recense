import type { RenderedBlock } from "@recense/contract";
import { expect, test } from "vitest";
import { type BlockSource, linkedDocFile, linkedPassage, resolveLinkedBlock, resolveLinkedContent } from "./resolve.ts";

const block = (id: string, text: string, level = 0): RenderedBlock => ({
  id,
  text,
  html: level ? `<h${level}>${text}</h${level}>` : `<p>${text}</p>`,
  kind: level ? "heading" : "paragraph",
  section: "overview",
});
const heading = block("overview-12345678", "Heading", 2);
const para = block("overview-00000001", "Some text");
const source = (...blocks: RenderedBlock[]): BlockSource => ({
  where: { area: "writeup", section: "Overview" },
  blocks,
});
const old = [source(heading, para), source(block("tldr-00000001", "Separate source"))];

test("sections stop at their source boundary or a heading of equal or higher level", () => {
  const read = (newest: BlockSource[]) => resolveLinkedBlock(heading.id, 1, old, 2, newest);
  expect(read(old)).toEqual({
    spot: "section",
    where: old[0]?.where,
    revision: 2,
    markdown: "## Heading\n\nSome text",
  });
  const updated = [
    source(heading, para, block("overview-00000002", "Subsection", 3), block("overview-00000003", "Next", 2)),
  ];
  expect(read(updated)).toMatchObject({
    markdown: "## Heading\n\nSome text\n\n### Subsection",
    note: "The linked section changed since revision 1.",
  });
});

test("resolves a moved quote only in blocks of the same kind and heading level", () => {
  const read = (newest: BlockSource[]) => resolveLinkedBlock(para.id, 1, old, 2, newest);
  expect(read([source(block("tldr-00000002", "Some text moved"))])).toMatchObject({
    revision: 2,
    markdown: "Some text moved",
    note: "The linked paragraph changed since revision 1.",
  });
  expect(read([source(block(para.id, para.text, 2))])).toMatchObject({
    revision: 1,
    markdown: "Some text",
    note: "The linked paragraph is not in revision 2. This is revision 1, where the link was made.",
  });
  expect(resolveLinkedBlock(para.id, 1, [], 2, old)).toBeUndefined();
  expect(resolveLinkedBlock(heading.id, 1, old, 2, [source(block(heading.id, "Heading", 3))])?.revision).toBe(1);
});

test("same-base renames follow the path in the base even across two renames", () => {
  const file = (path: string, oldPath: string | null) => ({ path, oldPath, role: "doc", mediaType: "text/html" });
  const original = { base: "a", files: [file("one.html", "base.html")] };
  const shown = { base: "a", files: [file("two.html", "base.html")] };
  expect(linkedDocFile(shown, "one.html", "text/html", original)?.path).toBe("two.html");
  expect(linkedDocFile({ ...shown, base: "b" }, "one.html", "text/html", original)).toBeUndefined();
});

test("finds a unique HTML quote and falls back when a newer revision lost it", () => {
  const span = "4.5.5.587d6ae6432797c6.525c72ebb1a664cc193beb0a9ae4a7bc";
  expect(linkedPassage("<p>dry <b>seeds</b> grow</p>", span)).toBe("seeds");
  expect(linkedPassage("<p>seedlings</p>", span)).toBeUndefined();
  const linked = {
    spot: "passage",
    where: { area: "doc", path: "plan.html" },
    revision: 1,
    markdown: "seeds",
  } as const;
  const newer = { ...linked, revision: 2 };
  expect(resolveLinkedContent(1, linked, 2, newer)).toEqual(newer);
  expect(resolveLinkedContent(1, linked, 2, undefined)).toMatchObject({
    revision: 1,
    note: expect.stringContaining("revision 2"),
  });
  expect(resolveLinkedContent(1, undefined, 2, undefined)).toBeUndefined();
});
