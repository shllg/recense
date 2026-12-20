import type { Io } from "../main.ts";

/** Stop at the first chunk over the byte limit, before decoding any partial character. */
export async function readStdin(io: Io, limit: number): Promise<Buffer> {
  const bytes = Buffer.alloc(limit);
  let length = 0;
  for await (const chunk of io.stdin ?? process.stdin) {
    const size = typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.byteLength;
    if (size > limit - length) throw new Error("too large");
    if (typeof chunk === "string") bytes.write(chunk, length);
    else bytes.set(chunk, length);
    length += size;
  }
  return bytes.subarray(0, length);
}
