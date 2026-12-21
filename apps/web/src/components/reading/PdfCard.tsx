import { FileText } from "lucide-react";
import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { pdfCardText } from "../../../../../packages/core/src/render/pdf-card.ts";
import { Icon } from "../ui/Icon.tsx";
import { type Thumbnail, usePdfPreviews } from "./PdfPreviews.tsx";

// A document can repeat the same marker many times. Share its image while any copy is visible.
const pictures = new WeakMap<ArrayBuffer, { url: string; users: number }>();

function PagePicture({ preview }: { preview: Thumbnail | null }) {
  const [failed, setFailed] = useState(false);
  const attach = useCallback(
    (image: HTMLImageElement | null) => {
      if (!image || !preview) return;
      const { png } = preview;
      try {
        const picture = pictures.get(png) ?? {
          url: URL.createObjectURL(new Blob([png], { type: "image/png" })),
          users: 0,
        };
        pictures.set(png, picture);
        picture.users++;
        image.src = picture.url;
        return () => {
          if (--picture.users === 0) {
            URL.revokeObjectURL(picture.url);
            pictures.delete(png);
          }
        };
      } catch {
        setFailed(true);
      }
    },
    [preview],
  );
  return preview && !failed ? (
    <img alt="" ref={attach} onError={() => setFailed(true)} />
  ) : (
    <Icon icon={FileText} size={24} />
  );
}

export type PdfCardHost = { host: HTMLAnchorElement; path: string; details: Element | null };

export function PdfCard({ host, path, details }: PdfCardHost) {
  const previews = usePdfPreviews();
  const resource = previews?.resources.get(path);
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!previews || !resource) return () => {};
      let active = true;
      void previews.draw(path).then(() => {
        if (active) notify();
      });
      return () => {
        active = false;
      };
    },
    [previews, resource, path],
  );
  const preview = useSyncExternalStore(subscribe, () => resource && previews?.cached(resource.url));

  const text = resource ? pdfCardText(path, resource.title, resource.pages ?? preview?.pages ?? null) : null;
  const label = text?.label;
  const fallbackClass = text?.name ? "recense-pdf-name" : "recense-pdf-title";
  useLayoutEffect(() => {
    if (!label) return;
    host.setAttribute("aria-label", label);
    const fallback = details?.querySelector(".recense-pdf-fallback");
    fallback?.classList.add(fallbackClass);
    return () => {
      fallback?.classList.remove(fallbackClass);
      host.removeAttribute("aria-label");
    };
  }, [host, label, details, fallbackClass]);
  if (!text) return null;
  // In a card-only block the path is already a live comment anchor in the server HTML.
  const lines = (
    <>
      {(!details || text.name) && (
        <span className="recense-pdf-title" dir="auto">
          {text.heading}
        </span>
      )}
      {!details && text.name && (
        <span className="recense-pdf-name">
          {text.folder && (
            <span className="recense-pdf-folder">
              <span className="recense-pdf-folder-text">{text.folder}</span>
            </span>
          )}
          <span className="recense-pdf-file">{text.file}</span>
        </span>
      )}
      <span>{text.summary}</span>
    </>
  );
  return (
    <>
      <span className="recense-pdf-picture" aria-hidden="true">
        {preview !== undefined && <PagePicture preview={preview} />}
      </span>
      {details ? createPortal(lines, details) : <span className="recense-pdf-details">{lines}</span>}
    </>
  );
}
