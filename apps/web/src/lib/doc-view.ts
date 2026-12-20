import type { RevisionView, ThreadView } from "@recense/contract";
import type { ReviewSearch } from "../router.tsx";

export type PdfResource = NonNullable<RevisionView["resources"]>[number] & { kind: "pdf" };
export type ReadingDoc = RevisionView["docs"][number] | PdfResource;

export function docsCount(revision?: RevisionView) {
  return (revision?.docs.length ?? 0) + (revision?.resources?.length ?? 0);
}

export function readingDocs(revision: RevisionView): ReadingDoc[] {
  return revision.resources?.length
    ? [...revision.docs, ...revision.resources.map((resource) => ({ ...resource, kind: "pdf" as const }))]
    : revision.docs;
}

export const docKey = (doc: ReadingDoc) => `${doc.kind}:${doc.path}`;

export function threadOnDoc(thread: ThreadView, doc: ReadingDoc) {
  const location = thread.placement.status === "placed" ? thread.placement.location : thread.target;
  if (!("path" in location) || location.path !== doc.path) return false;
  switch (location.kind) {
    case "source-lines":
      return doc.kind === "source";
    case "doc-span":
      return doc.kind === "markdown";
    case "html-span":
      return doc.kind === "html";
    case "pdf-page":
      return doc.kind === "pdf";
    default:
      return false;
  }
}

/** Carry display modes between docs, but source belongs only to a source entry. */
export const docView = (doc?: ReadingDoc, view?: ReviewSearch["view"]): ReviewSearch["view"] =>
  doc?.kind === "source" ? "source" : view === "source" ? undefined : view;

export function findDoc(docs: ReadingDoc[], path?: string, view?: ReviewSearch["view"]) {
  return (
    docs.find((doc) => doc.path === path && (view === "source" ? doc.kind === "source" : doc.kind !== "source")) ??
    (view !== "source" ? docs.find((doc) => doc.path === path) : undefined)
  );
}
