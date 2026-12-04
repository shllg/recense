import { LIMITS, type PublishRequest } from "@recense/contract";
import type { Block } from "@recense/core";
import { expect, test, vi } from "vitest";
import { ApiError } from "../http/errors.ts";
import { renderRevision } from "./render.ts";
import { type Executor, executeWork, serializeRendered } from "./work.ts";

vi.mock("@recense/contract", async (original) => {
  const contract = await original<typeof import("@recense/contract")>();
  return {
    ...contract,
    LIMITS: {
      ...contract.LIMITS,
      blocksPerRevision: 2,
      renderedBytesPerRevision: 600,
      headingLookupBytesPerRevision: 47,
      htmlPartsPerRevision: 2,
    },
  };
});
const input: PublishRequest = {
  reviewKey: "a".repeat(64),
  repo: null,
  branch: null,
  title: "Synthetic",
  base: null,
  head: null,
  topics: [],
  writeup: { overview: "", tldr: "", decisions: null, topics: {} },
  files: ["a.md", "b.md", "c.md"].map((path) => ({
    path,
    role: "doc",
    oldPath: null,
    oldBlob: null,
    newBlob: path === "c.md" ? "c".repeat(64) : "b".repeat(64),
    flag: null,
  })),
};
const block: Block = {
  id: "doc-aaaaaaaa-bbbbbbbb",
  section: "doc-aaaaaaaa",
  kind: "paragraph",
  html: `<p>${"x".repeat(130)}</p>`,
  text: "x".repeat(130),
};
test("rendered bytes count each shared path and stop later docs even with different sources", async () => {
  const execute = vi.fn<Executor>(async (work) =>
    work.kind === "doc-metadata"
      ? { kind: "doc-metadata", headings: [] }
      : work.kind === "writeup"
        ? { kind: "writeup", ...serializeRendered({ sections: [] }) }
        : work.kind === "doc"
          ? { kind: "doc", ...serializeRendered([block]) }
          : executeWork(work),
  );
  const result = await renderRevision(
    input,
    execute,
    async () => serializeRendered([block]).bytes,
    async () => new ArrayBuffer(0),
    async () => "stored",
  );
  expect([...result.docBlobs.keys()]).toEqual(["a.md"]);
  expect(result.unrendered).toEqual(["b.md", "c.md"]);
  expect(execute.mock.calls.filter(([work]) => work.kind === "doc")).toHaveLength(1);
});
test("a writeup alone above the byte cap has the fixed size error", async () => {
  await expect(
    renderRevision(
      input,
      async () => ({
        kind: "writeup",
        ...serializeRendered({
          sections: [
            { key: "overview", label: "Overview", topic: null, blocks: [{ ...block, html: "x".repeat(700) }] },
          ],
        }),
      }),
      async () => new ArrayBuffer(0),
      async () => new ArrayBuffer(0),
      async () => "stored",
    ),
  ).rejects.toMatchObject({ code: "too_large", message: "The writeup has too many blocks." });
});

test("doc metadata is bounded before storing any rendered blobs", async () => {
  const put = vi.fn(async () => "stored");
  await expect(
    renderRevision(
      input,
      async (work) =>
        work.kind === "doc-metadata"
          ? { kind: "doc-metadata", title: "x".repeat(200), headings: [{ level: 2, text: "y".repeat(200) }] }
          : executeWork(work),
      async () => new ArrayBuffer(0),
      async () => new ArrayBuffer(0),
      put,
    ),
  ).rejects.toMatchObject({ code: "too_large" });
  expect(put).not.toHaveBeenCalled();
});

test("lookup bytes have an independent budget even when metadata fits", async () => {
  const put = vi.fn(async () => "stored");
  await expect(
    renderRevision(
      { ...input, files: input.files.slice(0, 1) },
      async (work) =>
        work.kind === "doc-metadata"
          ? {
              kind: "doc-metadata",
              headings: [{ level: 2, text: "a".repeat(200), id: `user-content-${"b".repeat(187)}` }],
            }
          : executeWork(work),
      async () => new ArrayBuffer(0),
      async () => new ArrayBuffer(0),
      put,
    ),
  ).rejects.toMatchObject({ code: "too_large" });
  expect(put).not.toHaveBeenCalled();
});

test.each(["distinct lists", "UTF-8 name"])(
  "R1.8 the dedicated lookup budget counts overhead and %s before writeup work",
  async (kind) => {
    const put = vi.fn(async () => "stored");
    const execute = vi.fn<Executor>(async (work) =>
      work.kind === "doc-metadata"
        ? {
            kind: "doc-metadata",
            headings: [{ level: 2, text: "", id: kind === "UTF-8 name" ? "user-content-é" : "user-content-a" }],
          }
        : work.kind === "writeup"
          ? { kind: "writeup", ...serializeRendered({ sections: [] }) }
          : { kind: "doc", ...serializeRendered([]) },
    );
    const files = kind === "distinct lists" ? [input.files[0], input.files[2]] : [input.files[0]];
    await expect(
      renderRevision(
        { ...input, files: files.filter((file) => file !== undefined) },
        execute,
        async () => new ArrayBuffer(0),
        async () => new ArrayBuffer(0),
        put,
      ),
    ).rejects.toMatchObject({ code: "too_large" });
    expect(execute.mock.calls.some(([work]) => work.kind === "writeup")).toBe(false);
    expect(put).not.toHaveBeenCalled();
  },
);

test("R1.8 exactly the lookup cap is accepted and a shared heading list is charged once", async () => {
  const execute: Executor = async (work) =>
    work.kind === "doc-metadata"
      ? { kind: "doc-metadata", headings: [{ level: 2, text: "", id: "user-content-a" }] }
      : work.kind === "writeup"
        ? { kind: "writeup", ...serializeRendered({ sections: [] }) }
        : { kind: "doc", ...serializeRendered([]) };
  const result = await renderRevision(
    { ...input, files: input.files.slice(0, 2) },
    execute,
    async () => new ArrayBuffer(0),
    async () => new ArrayBuffer(0),
    async () => "stored",
  );
  expect(result.docBlobs.size).toBe(2);
});

test("source docs share the rendered-byte budget and skip metadata parsing", async () => {
  const execute = vi.fn<Executor>(async (work) => {
    if (work.kind === "writeup") return { kind: "writeup", ...serializeRendered({ sections: [] }) };
    if (work.kind === "source") {
      const bytes = new TextEncoder().encode(
        JSON.stringify({ language: "text", lines: [[{ text: "x".repeat(300) }]] }),
      ).buffer;
      return {
        kind: "source",
        bytes,
        linesBytes: bytes.byteLength,
        ids: new ArrayBuffer(0),
        count: 0,
      };
    }
    return executeWork(work);
  });
  const result = await renderRevision(
    { ...input, files: input.files.map((f) => ({ ...f, view: "source" })) },
    execute,
    async () => new ArrayBuffer(0),
    async () => new ArrayBuffer(0),
    async () => "stored",
  );
  expect([...result.sourceBlobs.keys()]).toEqual(["a.md"]);
  expect(result.unrendered).toEqual(["b.md", "c.md"]);
  expect(execute.mock.calls.filter(([work]) => work.kind === "doc-metadata")).toEqual([]);
  expect(result.metadata.size).toBe(0);
});

test.each(["source", "rendered"])("source parts leave room for both Markdown views (%s first)", async (first) => {
  const [file] = input.files;
  if (!file) throw new Error("Missing fixture doc");
  const source = { ...file, view: "source" as const };
  const files = first === "source" ? [source, file] : [file, source];
  // Two paragraphs fill the block budget. Their token lines fit the byte budget along with the rendered doc.
  const markdown = "A\n\nB";
  const onRendered = vi.fn<(bytes: number) => void>();
  const result = await renderRevision(
    { ...input, files },
    async (work) =>
      work.kind === "writeup" ? { kind: "writeup", ...serializeRendered({ sections: [] }) } : executeWork(work),
    async () => new TextEncoder().encode(markdown).buffer,
    async () => new ArrayBuffer(0),
    async (bytes) => bytes.toString("utf8"),
    undefined,
    onRendered,
  );
  expect(result.unrendered).toEqual([]);
  expect(result.docBlobs.has(file.path)).toBe(true);
  const stored = result.sourceBlobs.get(file.path);
  if (!stored) throw new Error("Missing stored source");
  const content = JSON.parse(stored);
  expect(content).not.toHaveProperty("parts");
  expect(content.lines).toHaveLength(3);
  expect(result.count).toBe(LIMITS.blocksPerRevision);
  expect(result.ids).toHaveLength(2);
  expect(result.sourceIds.size).toBe(0);
  expect(onRendered.mock.calls).toContainEqual([Buffer.byteLength(stored)]);
  const charged = onRendered.mock.calls.reduce((sum, [bytes]) => sum + bytes, 0);
  expect(charged).toBeLessThanOrEqual(LIMITS.renderedBytesPerRevision);
});

test.each([15, 500])("charges only the source parts that fit after a %i byte writeup", async (size) => {
  const files = input.files.slice(0, 1).map((file) => ({ ...file, view: "source" as const }));
  const onRendered = vi.fn<(bytes: number) => void>();
  const result = await renderRevision(
    { ...input, files },
    async (work) => {
      if (work.kind === "writeup")
        return {
          kind: "writeup",
          ...serializeRendered({ sections: [] }),
          bytes: new TextEncoder().encode('{"sections":[]}'.padEnd(size)).buffer,
        };
      return executeWork(work.kind === "source" ? { ...work, highlight: false } : work);
    },
    async () => new TextEncoder().encode("é").buffer,
    async () => new ArrayBuffer(0),
    async (bytes) => bytes.toString("utf8"),
    undefined,
    onRendered,
  );
  expect(result.unrendered).toEqual([]);
  const stored = result.sourceBlobs.get("a.md");
  if (!stored) throw new Error("Missing stored source");
  const content = JSON.parse(stored);
  expect(content.lines).toEqual([[{ text: "é" }]]);
  if (size === 15) expect(content.parts).toHaveLength(1);
  else expect(content).not.toHaveProperty("parts");
  expect(result.sourceIds.has("a.md")).toBe(size === 15);
  expect(result.count).toBe(size === 15 ? 1 : 0);
  const charged = onRendered.mock.calls.reduce((sum, [bytes]) => sum + bytes, 0);
  const metadataBytes = Buffer.byteLength(JSON.stringify(result.sourceMetadata.get("a.md")));
  expect(charged).toBe(size + Buffer.byteLength(stored) + metadataBytes);
  expect(charged).toBeLessThanOrEqual(LIMITS.renderedBytesPerRevision);
});

test("an import with room for source lines and one more byte drops optional HTML parts", async () => {
  const path = "page.html";
  const page = "<p>A</p>";
  const linesOnly = { language: "text", lines: [[{ text: page }]] };
  const writeup = serializeRendered({ sections: [] });
  const requiredBytes =
    writeup.bytes.byteLength +
    Buffer.byteLength(JSON.stringify({ title: path, headings: [] })) +
    Buffer.byteLength(JSON.stringify(linesOnly));
  let charged = LIMITS.importRenderedBytes - requiredBytes - 1;
  const onRendered = vi.fn((bytes: number) => {
    if (charged + bytes > LIMITS.importRenderedBytes) throw new ApiError("too_large");
    charged += bytes;
  });
  const htmlParts = { count: 0, exhausted: false, limit: 1 };
  const files = input.files.slice(0, 1).map((file) => ({ ...file, path, view: "source" as const }));
  const result = await renderRevision(
    { ...input, files },
    async (work) => {
      if (work.kind === "writeup") return { kind: "writeup", ...writeup };
      return executeWork(work.kind === "source" ? { ...work, highlight: false } : work);
    },
    async () => new TextEncoder().encode(page).buffer,
    async () => new ArrayBuffer(0),
    async (bytes) => bytes.toString("utf8"),
    undefined,
    onRendered,
    { htmlParts },
  );
  expect(result.unrendered).toEqual([]);
  expect(JSON.parse(result.sourceBlobs.get(path) ?? "null")).toEqual(linesOnly);
  expect(result.sourceIds.has(path)).toBe(false);
  expect(result.count).toBe(0);
  expect(htmlParts).toEqual({ count: 0, exhausted: false, limit: 1 });
  expect(onRendered.mock.results.at(-1)?.type).toBe("throw");
  onRendered(1);
  expect(charged).toBe(LIMITS.importRenderedBytes);
});

test.each(["revision", "import"])("both HTML views omit parts when the %s HTML budget is exhausted", async (budget) => {
  const [first, , last] = input.files;
  if (!first || !last) throw new Error("Missing fixture docs");
  const page = { ...last, path: "page.html" };
  const files = [{ ...page, view: "source" as const }, { ...first, path: "first.html" }, page];
  const result = await renderRevision(
    { ...input, files },
    async (work) =>
      work.kind === "writeup" ? { kind: "writeup", ...serializeRendered({ sections: [] }) } : executeWork(work),
    async (hash) => {
      const page = hash === first.newBlob && budget === "revision" ? "<p>A</p><p>B</p>" : "<p>C</p>";
      return new TextEncoder().encode(page).buffer;
    },
    async () => new ArrayBuffer(0),
    async (bytes) => bytes.toString("utf8"),
    undefined,
    undefined,
    budget === "import" ? { htmlParts: { count: 0, exhausted: false, limit: 1 } } : {},
  );
  expect(result.unrendered).toEqual([]);
  expect(result.htmlParts.has("first.html")).toBe(true);
  expect(result.htmlParts.has(page.path)).toBe(false);
  expect(result.sourceIds.has(page.path)).toBe(false);
  const content = JSON.parse(result.sourceBlobs.get(page.path) ?? "null");
  expect(content.lines).toHaveLength(1);
  expect(content).not.toHaveProperty("parts");
});

test("HTML source parts spend the remaining import budget in manifest order", async () => {
  const imported = { count: 0, exhausted: false, limit: 1 };
  const files = input.files.slice(0, 2).map((file) => ({
    ...file,
    path: file.path.replace(".md", ".html"),
    view: "source" as const,
  }));
  const result = await renderRevision(
    { ...input, files },
    async (work) => {
      if (work.kind === "writeup") return { kind: "writeup", ...serializeRendered({ sections: [] }) };
      return executeWork(work.kind === "source" ? { ...work, highlight: false } : work);
    },
    async () => new TextEncoder().encode("<p>C</p>").buffer,
    async () => new ArrayBuffer(0),
    async (bytes) => bytes.toString("utf8"),
    undefined,
    undefined,
    { htmlParts: imported },
  );
  expect(result.unrendered).toEqual([]);
  expect(result.count).toBe(1);
  expect([...result.sourceIds.keys()]).toEqual(["a.html"]);
  expect(JSON.parse(result.sourceBlobs.get("a.html") ?? "null").parts).toHaveLength(1);
  expect(JSON.parse(result.sourceBlobs.get("b.html") ?? "null")).toEqual({
    language: "text",
    lines: [[{ text: "<p>C</p>" }]],
  });
  expect(imported).toEqual({ count: 1, exhausted: true, limit: 1 });
});

test.each([
  { maxCount: 0, maxBytes: 600 },
  { maxCount: 10, maxBytes: 50 },
])("an exhausted parts budget still returns the source tokens", async (budget) => {
  const result = await executeWork({
    kind: "source",
    path: "notes.md",
    source: new TextEncoder().encode("Text.").buffer,
    highlight: false,
    parts: { language: "md", ...budget },
  });
  if (result.kind !== "source") throw new Error("Missing source");
  expect(JSON.parse(new TextDecoder().decode(result.bytes))).toEqual({
    language: "text",
    lines: [[{ text: "Text." }]],
  });
  expect(result.ids.byteLength).toBe(0);
});
