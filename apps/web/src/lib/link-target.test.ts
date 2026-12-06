import type { RenderedBlock, RevisionView } from "@recense/contract";
import { expect, test } from "vitest";
import { resolveBlockLink } from "./link-target.ts";

const original: RenderedBlock = {
  id: "plan-12345678",
  text: "Plant in spring",
  html: "<p>Plant in spring</p>",
  section: "plan",
  kind: "paragraph",
};
const moved = { ...original, section: "notes", id: "notes-12345678" };
function revision(seq: number, blocks: RenderedBlock[], docs: RevisionView["docs"] = []) {
  return {
    seq,
    files: [],
    base: null,
    writeup: { sections: [{ key: "overview" as const, label: "Plan", topic: null, blocks }] },
    docs,
  };
}
const linked = revision(1, [original]);

const repeat = { ...original, id: `${original.id}-2` };
const before = { ...original, id: "plan-23456789", text: "Prepare soil", html: "<p>Prepare soil</p>" };
const after = { ...original, id: "plan-34567890", text: "Water seeds", html: "<p>Water seeds</p>" };

test("an existing id lands directly on its own revision and is verified for an older link", () => {
  const shown = revision(2, [original]);
  expect(resolveBlockLink(shown, original.id, undefined, 2, false)).toEqual({ kind: "stay" });
  expect(resolveBlockLink(shown, original.id, undefined, 1, false)).toEqual({ kind: "lookup", revision: 1 });
  expect(resolveBlockLink(shown, original.id, undefined, 1, false, linked)).toEqual({
    kind: "stay",
    note: "This link was made on revision 1.",
  });
});

test("a heading that inherits a paragraph's id cannot take its place", () => {
  const paragraph = { ...original, text: "Install", html: "<p>Install</p>" };
  const heading = { ...paragraph, kind: "heading" as const, html: "<h2>Install</h2>" };
  const doc = {
    path: "setup.md",
    kind: "markdown" as const,
    blocks: [paragraph, { ...heading, id: `${heading.id}-2` }],
  };
  const from = revision(1, [], [doc]);
  const resolve = (blocks: RenderedBlock[]) =>
    resolveBlockLink(revision(2, [], [{ ...doc, blocks }]), paragraph.id, doc.path, 1, false, from);
  expect(resolve([heading])).toEqual({
    kind: "fallback",
    revision: 1,
    note: "The linked paragraph is not in revision 2. This is revision 1, where the link was made.",
  });
  expect(resolve([heading, { ...paragraph, id: moved.id }])).toEqual({ kind: "move", blockId: moved.id });
  expect(resolve([{ ...paragraph, text: "Install updates" }]).kind).toBe("fallback");
});

test("a missing block loads its origin and places its quote in a different section", () => {
  const shown = revision(2, [moved]);
  expect(resolveBlockLink(shown, original.id, undefined, 1, false)).toEqual({ kind: "lookup", revision: 1 });
  expect(resolveBlockLink(shown, original.id, undefined, 1, false, linked)).toEqual({
    kind: "move",
    blockId: moved.id,
  });
});

test("a paragraph keeps its identity when its footnote number changes", () => {
  const paragraph = (number: number) => ({ ...original, text: `A${number}`, html: `<p>A<sup>${number}</sup></p>` });
  expect(
    resolveBlockLink(revision(2, [paragraph(2)]), original.id, undefined, 1, false, revision(1, [paragraph(1)])),
  ).toEqual({ kind: "stay", note: "This link was made on revision 1." });
});

test.each(["deleted", "changed level"])("a heading that was %s cannot land on a different level", (change) => {
  const heading = { ...original, kind: "heading" as const, text: "Install", html: "<h2>Install</h2>" };
  const nested = { ...heading, html: "<h3>Install</h3>" };
  const old = change === "deleted" ? [heading, { ...nested, id: repeat.id }] : [heading];
  expect(resolveBlockLink(revision(2, [nested]), heading.id, undefined, 1, false, revision(1, old))).toEqual({
    kind: "fallback",
    revision: 1,
    note: "The linked section is not in revision 2. This is revision 1, where the link was made.",
  });
});

test("deleting the first of two equal paragraphs leaves its link unverified", () => {
  expect(
    resolveBlockLink(revision(2, [original]), original.id, undefined, 1, false, revision(1, [original, repeat])).kind,
  ).toBe("fallback");
});

test("adding a repeat after the linked paragraph preserves its id", () => {
  expect(
    resolveBlockLink(
      revision(2, [before, original, repeat]),
      original.id,
      undefined,
      1,
      false,
      revision(1, [before, original]),
    ),
  ).toEqual({ kind: "stay", note: "This link was made on revision 1." });
});

test("adding a repeat before the linked paragraph moves its link to the new id", () => {
  expect(
    resolveBlockLink(
      revision(2, [original, before, repeat]),
      original.id,
      undefined,
      1,
      false,
      revision(1, [before, original]),
    ),
  ).toEqual({ kind: "move", blockId: repeat.id });
});

test("two repeats with matching neighbours leave the link unverified", () => {
  const shown = revision(2, [before, original, repeat, after]);
  expect(resolveBlockLink(shown, original.id, undefined, 1, false, revision(1, [before, original, after])).kind).toBe(
    "fallback",
  );
});

test("a pinned link moves only within the shown revision", () => {
  const inherited = { ...original, kind: "heading" as const, html: "<h2>Plant in spring</h2>" };
  expect(resolveBlockLink(revision(2, [inherited]), original.id, undefined, 1, true, linked)).toEqual({
    kind: "missing",
    note: "Could not find the linked paragraph.",
  });
  const shown = revision(2, [moved]);
  expect(resolveBlockLink(shown, original.id, undefined, 1, true)).toEqual({ kind: "lookup", revision: 1 });
  expect(resolveBlockLink(shown, original.id, undefined, 1, true, linked)).toEqual({ kind: "move", blockId: moved.id });
});

test.each(["paragraph", "heading"] as const)("changed %s text falls back with the original noun", (kind) => {
  const shown = revision(2, [{ ...moved, text: "Water in summer" }]);
  expect(resolveBlockLink(shown, original.id, undefined, 1, false, revision(1, [{ ...original, kind }]))).toEqual({
    kind: "fallback",
    revision: 1,
    note: `The linked ${kind === "heading" ? "section" : "paragraph"} is not in revision 2. This is revision 1, where the link was made.`,
  });
});

test("a removed doc falls back even if another doc or the writeup contains its block", () => {
  const doc = { path: "plan.md", kind: "markdown" as const, blocks: [original] };
  expect(
    resolveBlockLink(
      revision(2, [original], [{ ...doc, path: "other.md" }]),
      original.id,
      doc.path,
      1,
      false,
      revision(1, [], [doc]),
    ).kind,
  ).toBe("fallback");
});

test("a block missing in both revisions, or in a pinned revision, stays missing", () => {
  const shown = revision(2, []);
  for (const result of [
    resolveBlockLink(shown, "absent", undefined, 1, false, linked),
    resolveBlockLink(shown, original.id, undefined, 1, true, linked),
    resolveBlockLink(shown, original.id, undefined, 2, false),
  ]) {
    expect(result).toEqual({ kind: "missing", note: "Could not find the linked paragraph." });
  }
});
