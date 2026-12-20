import { LIMITS } from "@recense/contract";

export async function fetchPdf(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("PDF request failed");
  const data = await response.arrayBuffer();
  if (data.byteLength > LIMITS.assetBytes) throw new Error("PDF exceeds size limit");
  return data;
}
