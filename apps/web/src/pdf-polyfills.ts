// The PDF frame and its in-process worker share these intrinsics.
if (!Promise.withResolvers) {
  Object.defineProperty(Promise, "withResolvers", {
    configurable: true,
    writable: true,
    value: function withResolvers<T>(this: PromiseConstructor) {
      let resolve: PromiseWithResolvers<T>["resolve"] | undefined;
      let reject: PromiseWithResolvers<T>["reject"] | undefined;
      const promise = new this<T>((res, rej) => {
        if (resolve !== undefined || reject !== undefined) throw new TypeError("Promise executor called twice");
        resolve = res;
        reject = rej;
      });
      if (typeof resolve !== "function" || typeof reject !== "function")
        throw new TypeError("Invalid promise executor");
      return { promise, resolve, reject };
    },
  });
}

if (!ArrayBuffer.prototype.transferToFixedLength) {
  Object.defineProperty(ArrayBuffer.prototype, "transferToFixedLength", {
    configurable: true,
    writable: true,
    value: function transferToFixedLength(this: ArrayBuffer, newLength: number | undefined = undefined) {
      // Read the intrinsic getter to reject non-ArrayBuffer receivers, including shared buffers.
      const currentLength: number = Reflect.get(ArrayBuffer.prototype, "byteLength", this);
      const length = newLength === undefined ? currentLength : Math.trunc(+newLength) || 0;
      if (length < 0 || !Number.isSafeInteger(length)) throw new RangeError("Invalid ArrayBuffer length");
      const source = new Uint8Array(this); // Throws for a detached buffer, including one detached during coercion.
      if (length === source.length && !Reflect.get(ArrayBuffer.prototype, "resizable", this))
        return structuredClone(this, { transfer: [this] });
      const result = new ArrayBuffer(length);
      new Uint8Array(result).set(source.subarray(0, length));
      structuredClone(this, { transfer: [this] });
      return result;
    },
  });
}

export {};
