// The frame bundles the legacy API and worker together into one classic script.
declare module "pdfjs-dist/legacy/build/pdf.mjs" {
  export { AnnotationMode } from "pdfjs-dist";

  type Options = import("pdfjs-dist/types/src/display/api").DocumentInitParameters;
  type AssetUrl = "cMapUrl" | "iccUrl" | "standardFontDataUrl" | "wasmUrl";
  // getFactoryUrlProp in this build accepts null for an absent asset base.
  export function getDocument(
    options: Omit<Options, AssetUrl> & Partial<Record<AssetUrl, string | null>>,
  ): import("pdfjs-dist").PDFDocumentLoadingTask;
}

declare module "pdfjs-dist/legacy/build/pdf.worker.mjs" {
  export const WorkerMessageHandler: object;
}
