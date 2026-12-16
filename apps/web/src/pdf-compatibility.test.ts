import { expect, onTestFinished, test, vi } from "vitest";
import { FixturePdf } from "./test/pdf.ts";

test("the PDF frame opens a document when the engine lacks newer byte and map methods", async () => {
  const methods = [
    [Uint8Array.prototype, "toHex"],
    [Uint8Array, "fromBase64"],
    [Map.prototype, "getOrInsertComputed"],
  ] as const;
  for (const [target, key] of methods) {
    const original = Object.getOwnPropertyDescriptor(target, key);
    onTestFinished(() => {
      if (original) Object.defineProperty(target, key, original);
      else Reflect.deleteProperty(target, key);
    });
    expect(Reflect.deleteProperty(target, key)).toBe(true);
  }

  vi.resetModules();
  await import("../pdf-frame.ts");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const pdf = new FixturePdf();
  pdf.page("");
  pdf.page("");
  const task = getDocument({ data: pdf.finish().buffer, enableXfa: false, useWasm: false, useWorkerFetch: false });
  try {
    expect((await task.promise).numPages).toBe(2);
    for (const [target, key] of methods) expect(Reflect.get(target, key)).toBeTypeOf("function");
  } finally {
    await task.destroy();
  }
});
