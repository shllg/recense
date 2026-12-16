import { createHash } from "node:crypto";
import type { Context } from "hono";
import { BRIDGE_SOURCE } from "../content/bridge.gen.ts";

export const DOWNLOAD_CSP =
  "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:; base-uri 'none'; form-action 'none'";
export const APP_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
export const isApiPath = (path: string) => path === "/api/v1" || path.startsWith("/api/v1/");
export const MERMAID_CSP = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:";
const PDF_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'none'; worker-src 'none'; frame-src 'none'";
const CONTENT_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self'; connect-src 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'self'";
// Hash the exact injected text once. Only successful doc responses allow this script.
export const HTML_DOC_CSP = CONTENT_CSP.replace(
  "script-src 'none'",
  `script-src 'sha256-${createHash("sha256").update(BRIDGE_SOURCE).digest("base64")}'`,
);
export function headersForPath(path: string): Record<string, string> {
  if (path.startsWith("/content/")) {
    return {
      "Content-Security-Policy": CONTENT_CSP,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": "no-store",
    };
  }
  const framePolicy = path === "/mermaid-frame.html" ? MERMAID_CSP : path === "/pdf-frame.html" ? PDF_CSP : undefined;
  return {
    "Content-Security-Policy": framePolicy ?? APP_CSP,
    "X-Frame-Options": framePolicy ? "SAMEORIGIN" : "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    ...(isApiPath(path) ? { "Cache-Control": "no-store" } : {}),
  };
}
export function responseHeaders(c: Context) {
  for (const [name, value] of Object.entries(headersForPath(c.req.path))) c.header(name, value);
}
