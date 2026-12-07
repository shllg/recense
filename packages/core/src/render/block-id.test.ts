import { expect, test } from "vitest";
import { blockIdentity } from "./block-id.ts";
import { renderMarkdown } from "./markdown.ts";

test("repeated paragraphs have different ids and the same section and hash", async () => {
  const [first, repeat] = await renderMarkdown("Plant in spring\n\nPlant in spring", "overview");
  if (!first || !repeat) throw new Error("Missing repeated paragraph");
  expect(first.id).toMatch(/^overview-[0-9a-f]{8}$/);
  expect(repeat.id).toBe(`${first.id}-2`);
  expect(blockIdentity(first.id)).toBe(first.id);
  expect(blockIdentity(repeat.id)).toBe(first.id);
});

test("an all-digit hash stays part of the identity", () => {
  expect(blockIdentity("doc-abcdef12-12345678")).toBe("doc-abcdef12-12345678");
  expect(blockIdentity("doc-abcdef12-12345678-2")).toBe("doc-abcdef12-12345678");
});
