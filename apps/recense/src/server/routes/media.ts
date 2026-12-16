import { SAMPLE_IMAGE_HASH, SAMPLE_SVG } from "@recense/core";
import { and, eq, isNotNull, isNull, or } from "drizzle-orm";
import type { Context, Hono } from "hono";
import { files, reviews, revisions } from "../../db/schema.ts";
import type { ByteRange } from "../../store/blob-read.ts";
import type { AppDeps } from "../app.ts";
import type { AppEnv } from "../auth/principal.ts";
import { ApiError, errorResponse } from "../http/errors.ts";
import { mediaAsset } from "../media.ts";

function byteRange(header: string | undefined, size: number): ByteRange | "unsatisfiable" | undefined {
  if (!header) return;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || (!match[1] && !match[2])) return;
  // Compare before clamping so even oversized decimal bounds retain their order.
  const length = BigInt(size);
  const last = match[2] ? BigInt(match[2]) : undefined;
  if (!match[1]) {
    if (!last || !size) return "unsatisfiable";
    return { start: last < length ? Number(length - last) : 0, end: size - 1 };
  }
  const first = BigInt(match[1]);
  if (last !== undefined && first > last) return;
  if (first >= length) return "unsatisfiable";
  return { start: Number(first), end: last !== undefined && last < length ? Number(last) : size - 1 };
}

async function serveMedia(
  c: Context<AppEnv>,
  type: string,
  size: number,
  body: (range?: ByteRange) => Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>,
  close?: () => Promise<void>,
) {
  const head = c.req.method === "HEAD";
  const range = byteRange(head ? undefined : c.req.header("Range"), size);
  let content = null;
  if (head || range === "unsatisfiable") await close?.();
  else {
    try {
      content = body(range);
    } catch (error) {
      await close?.();
      throw error;
    }
  }

  c.header("X-Content-Type-Options", "nosniff");
  c.header("Cross-Origin-Resource-Policy", "same-origin");
  c.header("Cache-Control", "no-store");
  c.header("Content-Security-Policy", "sandbox; default-src 'none'");
  if (range === "unsatisfiable") {
    c.header("Content-Range", `bytes */${size}`);
    return errorResponse(c, "range_not_satisfiable");
  }

  c.header("Accept-Ranges", "bytes");
  c.header("Content-Type", type);
  c.header("Content-Disposition", type === "application/pdf" ? "attachment" : "inline");
  c.header("Content-Length", String(range ? range.end - range.start + 1 : size));
  if (range) c.header("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
  return content === null ? c.body(null) : c.body(content, range ? 206 : 200);
}

/** Serves writeup and Markdown doc media by content hash with a locked-down response. */
export function mediaRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  app.get("/api/v1/media/:sha256", async (c) => {
    const ownerId = c.get("principal").ownerId;
    const hash = c.req.param("sha256");
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new ApiError("not_found");
    if (hash === SAMPLE_IMAGE_HASH) {
      const bytes = new TextEncoder().encode(SAMPLE_SVG);
      return serveMedia(c, "image/svg+xml", bytes.length, (range) =>
        range ? bytes.subarray(range.start, range.end + 1) : bytes,
      );
    }
    const type = await deps.db.read(async (q) => {
      const file = await q
        .select({ mediaType: files.mediaType })
        .from(files)
        .innerJoin(revisions, and(eq(revisions.ownerId, ownerId), eq(revisions.id, files.revisionId)))
        .innerJoin(reviews, and(eq(reviews.ownerId, ownerId), eq(reviews.id, revisions.reviewId)))
        .where(
          and(
            eq(files.ownerId, ownerId),
            // Moved copies remain readable; otherwise binned reviews keep bytes only for restore.
            or(isNull(reviews.binnedAt), isNotNull(reviews.movedToUrl)),
            eq(files.newBlob, hash),
            mediaAsset(q, ownerId),
          ),
        )
        // The same bytes can sit under two media types; pick one type deterministically.
        .orderBy(files.mediaType)
        .limit(1)
        .get();
      if (!file) throw new ApiError("not_found");
      return file.mediaType;
    });
    const read = await deps.blobs.open(ownerId, hash, c.req.raw.signal);
    if (!read) throw new ApiError("not_found");
    return serveMedia(c, type, read.size, (range) => read.stream(range), read.close);
  });
}
