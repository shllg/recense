import { extname } from "node:path";
import {
  type DocView,
  docViewOf,
  isPdfPath,
  isRenderedHtmlDoc,
  isRenderedMarkdownDoc,
  mediaExtension,
  type PublishFile,
  pdfSignatureError,
  recordingSignatureError,
  VIDEO_EXTENSIONS,
} from "@recense/contract";
import { ApiError } from "../http/errors.ts";

export async function checkRecordingSignatures(
  files: PublishFile[],
  readHead: (hash: string) => Promise<ArrayBuffer>,
  signatureError = recordingSignatureError,
) {
  const markdown = files.filter(isRenderedMarkdownDoc);
  const parents = new Set(markdown.map((doc) => doc.path));
  const listed = new Set(markdown.flatMap((doc) => doc.assets ?? []));
  const checked = new Set<string>();
  for (const file of files) {
    if (file.role !== "asset" || !file.newBlob) continue;
    // A Markdown doc can list an asset owned by an HTML doc.
    if (file.parent !== undefined && !parents.has(file.parent) && !listed.has(file.path)) continue;
    const extension = mediaExtension(file.path);
    if (!VIDEO_EXTENSIONS.has(extension)) continue;
    const key = `${extension}:${file.newBlob}`;
    if (checked.has(key)) continue;
    const head = await readHead(file.newBlob);
    if (signatureError(extension, new Uint8Array(head)))
      throw new ApiError("invalid_request", { kind: "recording_signature", path: file.path });
    checked.add(key);
  }
}

export async function checkPdfSignatures(files: PublishFile[], readHead: (hash: string) => Promise<ArrayBuffer>) {
  const checked = new Set<string>();
  for (const file of files) {
    if (
      file.role !== "asset" ||
      file.parent !== undefined ||
      !isPdfPath(file.path) ||
      !file.newBlob ||
      checked.has(file.newBlob)
    )
      continue;
    if (pdfSignatureError(new Uint8Array(await readHead(file.newBlob))))
      throw new ApiError("invalid_request", { kind: "pdf_signature", path: file.path });
    checked.add(file.newBlob);
  }
}

export function mediaType(path: string): string {
  const types: Record<string, string> = {
    md: "text/markdown",
    markdown: "text/markdown",
    html: "text/html",
    htm: "text/html",
    js: "text/javascript",
    mjs: "text/javascript",
    css: "text/css",
    json: "application/json",
    pdf: "application/pdf",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    svg: "image/svg+xml",
    webp: "image/webp",
    avif: "image/avif",
    ico: "image/x-icon",
    bmp: "image/bmp",
    woff: "font/woff",
    woff2: "font/woff2",
    ttf: "font/ttf",
    otf: "font/otf",
    mp4: "video/mp4",
    webm: "video/webm",
    ogg: "audio/ogg",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    m4a: "audio/mp4",
  };
  const extension = extname(path).slice(1).toLowerCase();
  return Object.hasOwn(types, extension) ? (types[extension] ?? "text/plain") : "text/plain";
}

export function fileMediaType(file: { role: string; path: string; view?: DocView }): string {
  if (file.role === "questions") return "application/json";
  if (file.role === "diff" || (file.role === "doc" && docViewOf(file) === "source")) return "text/plain";
  if (file.role === "doc") return isRenderedHtmlDoc(file) ? "text/html" : "text/markdown";
  return mediaType(file.path);
}
