import { waitFor } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import html from "../pdf-frame.html?raw";
import { FixturePdf } from "./test/pdf.ts";

test("the PDF frame opens a document without native support for newer built-ins", async () => {
  const methods = [
    [Uint8Array.prototype, "toHex"],
    [Uint8Array, "fromBase64"],
    [Map.prototype, "getOrInsertComputed"],
    [Promise, "withResolvers"],
    [ArrayBuffer.prototype, "transferToFixedLength"],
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
  const { startPdfFrame } = await import("../pdf-frame.ts");
  const post = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
  onTestFinished(() => post.mockRestore());
  const root = new DOMParser().parseFromString(html, "text/html").body;
  onTestFinished(startPdfFrame(root));
  const pdf = new FixturePdf();
  pdf.page("");
  pdf.page("");
  window.dispatchEvent(
    new MessageEvent("message", {
      source: window.parent,
      data: { type: "recense:pdf-open", theme: "dark", data: pdf.finish().buffer },
    }),
  );
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  expect(post).toHaveBeenCalledWith({ type: "recense:pdf-loaded", pages: 2 }, "*");
  await waitFor(() => expect(root.querySelectorAll(".page")).toHaveLength(2));
  for (const [target, key] of methods) expect(Reflect.get(target, key)).toBeTypeOf("function");
});
