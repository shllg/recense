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
    resolveBlockLink(shown, original.id, undefined, 1, true),
    resolveBlockLink(shown, original.id, undefined, 2, false),
  ]) {
    expect(result).toEqual({ kind: "missing", note: "Could not find the linked paragraph." });
  }
});
