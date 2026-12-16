import { beforeEach, expect, onTestFinished, test, vi } from "vitest";

beforeEach(async () => {
  for (const [target, key] of [
    [Promise, "withResolvers"],
    [ArrayBuffer.prototype, "transferToFixedLength"],
  ] as const) {
    const native = Object.getOwnPropertyDescriptor(target, key);
    onTestFinished(() => {
      if (native) Object.defineProperty(target, key, native);
      else Reflect.deleteProperty(target, key);
    });
    expect(Reflect.deleteProperty(target, key)).toBe(true);
  }
  vi.resetModules();
  await import("./pdf-polyfills.ts");
});

test("withResolvers uses the receiving constructor and supplies working resolve and reject functions", async () => {
  class SubPromise<T> extends Promise<T> {}
  const success = SubPromise.withResolvers<number>();
  expect(success.promise).toBeInstanceOf(SubPromise);
  success.resolve(42);
  await expect(success.promise).resolves.toBe(42);
  const failure = Promise.withResolvers();
  failure.reject(new Error("rejected"));
  await expect(failure.promise).rejects.toThrow("rejected");
});

test.each([
  [undefined, [1, 2, 3]],
  [2, [1, 2]],
  [5, [1, 2, 3, 0, 0]],
  [0, []],
] as const)("transferring to length %s preserves the prefix and detaches the source", (length, expected) => {
  const { buffer } = Uint8Array.of(1, 2, 3);
  const result = buffer.transferToFixedLength(length);
  expect([...new Uint8Array(result)]).toEqual(expected);
  expect(buffer.byteLength).toBe(0);
  expect(() => buffer.transferToFixedLength()).toThrow(TypeError);
});

test("a transfer with the same length makes a resizable buffer fixed-length", () => {
  const buffer = new ArrayBuffer(4, { maxByteLength: 8 });
  expect(buffer.transferToFixedLength().resizable).toBe(false);
  expect(buffer.byteLength).toBe(0);
});

test("invalid lengths leave the original buffer attached", () => {
  const buffer = new ArrayBuffer(4);
  for (const invalid of [-1, Infinity, 2 ** 53])
    expect(() => buffer.transferToFixedLength(invalid)).toThrow(RangeError);
  expect(buffer.byteLength).toBe(4);
});
