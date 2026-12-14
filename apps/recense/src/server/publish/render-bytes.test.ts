import { createHash } from "node:crypto";
import { LIMITS, type PublishRequest } from "@recense/contract";
import type { Block } from "@recense/core";
import { expect, test, vi } from "vitest";
import { ApiError } from "../http/errors.ts";
import { WorkTimeout } from "./executor.ts";
import { type HtmlPartBudget, renderRevision } from "./render.ts";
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
test.each(["match", "over budget", "timeout", "miss"])(
  "doc quote patch storage and accounting on %s",
  async (outcome) => {
    const writeup = {
      sections: [],
      newInRevision: [{ blockIds: ["newInRevision-12345678"] }, { blockIds: ["newInRevision-abcdef12"] }],
    };
    const doc = { ...block, text: "Water daily", html: "<p>Water daily</p>" };
    const metadataBytes = Buffer.byteLength(JSON.stringify({ title: "a.md", headings: [] }));
    const original = serializeRendered(writeup);
    const patched = {
      ...writeup,
      newInRevision: writeup.newInRevision.map((entry) => ({ ...entry, blockId: doc.id })),
    };
    const patchedBytes = Buffer.byteLength(JSON.stringify(patched));
    const available =
      LIMITS.renderedBytesPerRevision - metadataBytes - patchedBytes - serializeRendered([doc]).bytes.byteLength;
    doc.html += " ".repeat(available + (outcome === "over budget" ? 1 : 0));
    const stored = new Map<string, Buffer>();
    let charged = 0;
    const quote = outcome === "miss" ? "missing" : doc.text;
    const execute = vi.fn<Executor>(async (work) => {
      if (work.kind === "writeup") return { kind: "writeup", ...original, newsIndexes: [0, 1] };
      if (work.kind === "doc")
        return { kind: "doc", ...serializeRendered([doc]), quoteMatches: [outcome === "miss" ? null : doc.id] };
      if (work.kind === "news-patch") {
        const transferred = structuredClone(work, { transfer: [work.bytes] });
        if (outcome === "timeout") throw new WorkTimeout();
        return executeWork(transferred);
      }
      return { kind: "doc-metadata", headings: [] };
    });
    const result = await renderRevision(
      {
        ...input,
        files: input.files.slice(0, 1),
        writeup: {
          ...input.writeup,
          newInRevision: [
            { text: "Updated watering.", doc: "a.md", quote },
            { text: "Clarified schedule.", doc: "a.md", quote },
          ],
        },
      },
      execute,
      async () => new ArrayBuffer(0),
      async () => new ArrayBuffer(0),
      async (bytes) => {
        const key = createHash("sha256").update(bytes).digest("hex");
        stored.set(key, bytes);
        return key;
      },
      undefined,
      (bytes) => {
        charged += bytes;
      },
    );
    expect(result.unrendered).toEqual([]);
    expect(execute.mock.calls.find(([work]) => work.kind === "doc")?.[0]).toMatchObject({ quotes: [quote] });
    expect(execute.mock.calls.filter(([work]) => work.kind === "news-patch")).toHaveLength(outcome === "miss" ? 0 : 1);
    expect(stored.get(result.renderedBlob)?.toString()).toBe(JSON.stringify(outcome === "match" ? patched : writeup));
    expect(charged).toBe(
      metadataBytes +
        serializeRendered([doc]).bytes.byteLength +
        (outcome === "match" ? patchedBytes : original.bytes.byteLength),
    );
  },
);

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

type Doc = { path: string; text: string; view?: "source" };

async function renderDocs(
  docs: Doc[],
  options: {
    writeupBytes?: number;
    htmlParts?: HtmlPartBudget;
    onRendered?: (bytes: number) => void;
    unrendered?: string[];
    failFirstParts?: boolean;
  } = {},
) {
  const sources = new Map<string, string>();
  const files = docs.map(({ text, ...doc }) => {
    const newBlob = createHash("sha256").update(text).digest("hex");
    sources.set(newBlob, text);
    return { ...doc, role: "doc" as const, newBlob, oldBlob: null, oldPath: null, flag: null };
  });
  const events: string[] = [];
  let failParts = options.failFirstParts;
  const execute = vi.fn<Executor>(async (work) => {
    if (work.kind === "source") {
      events.push(work.path);
      if (failParts && work.parts) {
        failParts = false;
        throw new Error("Synthetic parts timeout");
      }
    }
    if (work.kind === "writeup") {
      const result = serializeRendered({ sections: [] });
      return {
        kind: "writeup",
        ...result,
        bytes: options.writeupBytes ? new ArrayBuffer(options.writeupBytes) : result.bytes,
      };
    }
    return executeWork(work.kind === "source" ? { ...work, highlight: false } : work);
  });
  const result = await renderRevision(
    { ...input, files },
    execute,
    async (hash) => new TextEncoder().encode(sources.get(hash) ?? hash).buffer,
    async () => new ArrayBuffer(0),
    async (bytes) => {
      events.push("put");
      return bytes.toString("utf8");
    },
    undefined,
    options.onRendered,
    { htmlParts: options.htmlParts },
  );
  expect(result.unrendered).toEqual(options.unrendered ?? []);
  const stored = (path: string) => JSON.parse(result.sourceBlobs.get(path) ?? "null");
  const jobs = execute.mock.calls.flatMap(([job]) => (job.kind === "source" ? [job] : []));
  return { result, stored, jobs, events };
}

test.each(["source", "rendered"])(
  "Markdown twins keep parts after the part budget is exhausted (%s first)",
  async (first) => {
    const rendered = { path: "a.md", text: "A\n\nB" };
    const source = { ...rendered, view: "source" as const };
    const docs = first === "source" ? [source, rendered] : [rendered, source];
    const { result, stored, jobs } = await renderDocs([
      { path: "over.md", text: "X\n\nY\n\nZ", view: "source" },
      ...docs,
    ]);
    expect(stored("over.md")).not.toHaveProperty("parts");
    expect(result.docBlobs.has(rendered.path)).toBe(true);
    expect(result.count).toBe(LIMITS.blocksPerRevision);
    expect(jobs.at(-1)?.parts?.maxCount).toBe(result.count);
    expect(stored(source.path).parts).toHaveLength(2);
  },
);

test("a Markdown twin stores lines only when its rendered blocks exceed the block budget", async () => {
  const doc = { path: "over.md", text: "A\n\nB\n\nC" };
  const { result, stored, jobs } = await renderDocs([{ ...doc, view: "source" }, doc], { unrendered: [doc.path] });
  expect(result.docBlobs.has(doc.path)).toBe(false);
  expect(stored(doc.path).lines).toHaveLength(5);
  expect(stored(doc.path)).not.toHaveProperty("parts");
  expect(jobs[0]?.parts).toBeUndefined();
});

test("a Markdown twin uses the block budget at the earlier source position", async () => {
  const doc = { path: "first.md", text: "A\n\nB" };
  const later = { path: "later.md", text: "C" };
  const { result, stored } = await renderDocs([{ ...doc, view: "source" }, later, doc], { unrendered: [later.path] });
  expect([...result.docBlobs.keys()]).toEqual([doc.path]);
  expect(stored(doc.path).parts).toHaveLength(2);
  expect(result.count).toBe(LIMITS.blocksPerRevision);
});

test("Markdown twin parts leave both part budgets for other source views across revisions", async () => {
  const htmlParts = { count: 0, exhausted: false, limit: 2 };
  const doc = { path: "a.md", text: "A" };
  const docs = [doc, { ...doc, view: "source" as const }];
  const first = await renderDocs([...docs, { path: "other.md", text: "B\n\nC", view: "source" }], { htmlParts });
  expect(first.stored(doc.path).parts).toHaveLength(1);
  expect(first.stored("other.md").parts).toHaveLength(2);
  expect(htmlParts.count).toBe(2);

  const next = await renderDocs([{ path: "other.md", text: "D", view: "source" }, ...docs], { htmlParts });
  expect(next.stored("other.md")).not.toHaveProperty("parts");
  expect(htmlParts.exhausted).toBe(true);
  expect(next.stored(doc.path).parts).toHaveLength(1);
});

test.each(["<p>A</p>", "<p></p>"])("a failed HTML parts pass allows the next alias to retry (%s)", async (text) => {
  const docs = ["a.html", "b.html", "c.html"].map((path) => ({ path, text, view: "source" as const }));
  const { stored, jobs } = await renderDocs(docs, { failFirstParts: true });
  expect(stored("a.html")).not.toHaveProperty("parts");
  expect(jobs.map((job) => [job.path, !!job.parts])).toEqual([
    ["a.html", true],
    ["a.html", false],
    ["b.html", true],
  ]);
  expect(stored("b.html").parts).toHaveLength(text.includes("A") ? 1 : 0);
  expect(stored("c.html")).toEqual(stored("b.html"));
});

test("source parts leave the full block budget for a later Markdown doc", async () => {
  const { result, stored } = await renderDocs([
    { path: "a.md", text: "A\n\nB", view: "source" },
    { path: "other.md", text: "C\n\nD" },
  ]);
  expect(stored("a.md").parts).toHaveLength(2);
  expect(result.docBlobs.has("other.md")).toBe(true);
  expect(result.count).toBe(LIMITS.blocksPerRevision);
});

test("source parts fit alongside a writeup that leaves room only for source lines", async () => {
  const text = "é".repeat(155);
  const lines = { language: "text", lines: [[{ text }]] };
  const metadata = { title: "a.md", headings: [] };
  const writeupBytes =
    LIMITS.renderedBytesPerRevision - Buffer.byteLength(JSON.stringify(lines) + JSON.stringify(metadata));
  const onRendered = vi.fn<(bytes: number) => void>();
  const { result, stored } = await renderDocs([{ path: "a.md", text, view: "source" }], {
    writeupBytes,
    onRendered,
  });
  expect(stored("a.md")).toMatchObject({ ...lines, parts: [expect.objectContaining({ start: 1, end: 1 })] });
  expect(result.count).toBe(0);
  expect(onRendered.mock.calls.reduce((sum, [bytes]) => sum + bytes, 0)).toBe(LIMITS.renderedBytesPerRevision);
});

test("source parts leave import bytes for the next revision's writeup", async () => {
  const page = { path: "doc.htm", text: "<p>A</p>", view: "source" as const };
  const lines = { language: "text", lines: [[{ text: page.text }]] };
  const metadata = { title: page.path, headings: [] };
  const writeupBytes = serializeRendered({ sections: [] }).bytes.byteLength;
  const required = 2 * writeupBytes + Buffer.byteLength(JSON.stringify(metadata) + JSON.stringify(lines));
  expect(required).toBe(114);
  // Of the 148 remaining bytes, rev 1 would spend 147 with parts, leaving one byte for rev 2.
  let charged = LIMITS.importRenderedBytes - 148;
  const onRendered = (bytes: number) => {
    if (charged + bytes > LIMITS.importRenderedBytes) throw new ApiError("too_large");
    charged += bytes;
  };
  const htmlParts = { count: 0, exhausted: false, limit: 1 };
  const { stored } = await renderDocs([page], { onRendered, htmlParts });
  expect(stored(page.path).parts).toHaveLength(1);
  await renderDocs([], { onRendered, htmlParts });
  expect(charged).toBe(LIMITS.importRenderedBytes - 148 + required);
  expect(htmlParts.count).toBe(1);
});

test.each(["import", "revision"])("rendered HTML charges first and source overflow sticks for the %s", async (cap) => {
  const htmlParts = { count: 0, exhausted: false, limit: cap === "import" ? 2 : 10 };
  const { result, stored, jobs } = await renderDocs(
    [
      { path: "over.md", text: "A\n\nB", view: "source" },
      { path: "later.html", text: "<p>C</p>", view: "source" },
      { path: "first.html", text: "<p>Z</p>" },
    ],
    { htmlParts },
  );
  expect(result.htmlParts.get("first.html")).toHaveLength(1);
  expect(stored("over.md")).not.toHaveProperty("parts");
  expect(stored("later.html")).not.toHaveProperty("parts");
  expect(jobs.map((job) => job.parts?.maxCount)).toEqual([1, undefined]);
  expect(htmlParts).toMatchObject({ count: 1, exhausted: cap === "import" });
});

test("stores source parts before rendering the next source row", async () => {
  const htmlParts = { count: 0, exhausted: false, limit: 1 };
  const { stored, events } = await renderDocs(
    [
      { path: "first.md", text: "First", view: "source" },
      { path: "later.html", text: "<p>Other</p>", view: "source" },
      { path: "later.html", text: "" },
    ],
    { htmlParts },
  );
  expect(events.slice(events.indexOf("first.md"), events.indexOf("later.html") + 1)).toEqual([
    "first.md",
    "put",
    "later.html",
  ]);
  expect(stored("first.md").parts).toHaveLength(1);
  // A rendered row at the same path with different bytes gives no exemption.
  expect(stored("later.html")).not.toHaveProperty("parts");
  expect(htmlParts).toMatchObject({ count: 1, exhausted: true });
});

test.each(["kept", "dropped"])("HTML source follows its %s rendered twin without a second charge", async (decision) => {
  const page = { path: "page.html", text: "<p>A</p><p>B</p>" };
  const htmlParts = { count: 0, exhausted: false, limit: decision === "kept" ? 2 : 1 };
  const { result, stored, jobs } = await renderDocs([{ ...page, view: "source" }, page], { htmlParts });
  if (decision === "kept") {
    expect(result.htmlParts.get(page.path)).toHaveLength(2);
    expect(stored(page.path).parts).toHaveLength(2);
    expect(htmlParts).toMatchObject({ count: 2, exhausted: false });
  } else {
    expect(result.htmlParts.has(page.path)).toBe(false);
    expect(stored(page.path)).not.toHaveProperty("parts");
    expect(jobs[0]?.parts).toBeUndefined();
    expect(htmlParts).toMatchObject({ count: 0, exhausted: true });
  }
});

test("cached HTML source aliases charge per row and store only lines after overflow", async () => {
  const docs = ["a.html", "b.html", "c.html"].map((path) => ({ path, text: "<p>A</p>", view: "source" as const }));
  const htmlParts = { count: 0, exhausted: false, limit: 2 };
  const { result, stored, jobs } = await renderDocs(docs, { htmlParts });
  expect(jobs).toHaveLength(1);
  expect([...result.sourceHashes.keys()]).toEqual(["a.html", "b.html"]);
  expect(stored("b.html")).toEqual(stored("a.html"));
  expect(stored("c.html")).toEqual({ language: "text", lines: [[{ text: "<p>A</p>" }]] });
  expect(htmlParts).toMatchObject({ count: 2, exhausted: true });
});

test.each(["alone", "joined", "divergent"])(
  "keeps an empty hash list for a %s source view with parts",
  async (view) => {
    const doc = { path: "page.html", text: "<!-- empty -->" };
    const rendered = view === "alone" ? [] : [{ ...doc, text: view === "joined" ? doc.text : "<p>Rendered</p>" }];
    const { result, stored } = await renderDocs([{ ...doc, view: "source" }, ...rendered]);
    expect(stored(doc.path).parts).toEqual([]);
    expect(result.sourceHashes.get(doc.path)).toEqual({ view, hashes: new ArrayBuffer(0) });
  },
);

test("the largest stored source part uses at most 55 JSON bytes including its separator", async () => {
  const { LIMITS: limits } = await vi.importActual<typeof import("@recense/contract")>("@recense/contract");
  const { stored } = await renderDocs([{ path: "a.md", text: "A", view: "source" }]);
  const count = Math.max(limits.htmlPartsPerRevision, limits.blocksPerRevision, limits.htmlPartsPerDoc);
  const part = {
    ...stored("a.md").parts[0],
    hash: `ffffffff-${count}`,
    start: limits.sourceLinesPerRevision,
    end: limits.sourceLinesPerRevision,
  };
  expect(Buffer.byteLength(JSON.stringify(part)) + 1).toBeLessThanOrEqual(55);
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
