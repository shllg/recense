import { FileText } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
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

export function PdfCard({ host, path }: { host: HTMLAnchorElement; path: string }) {
  const previews = usePdfPreviews();
  const resource = previews?.resources.get(path);
  const [preview, setPreview] = useState<Thumbnail | null>();
  useEffect(() => {
    if (!previews || !resource) return;
    let active = true;
    void previews.draw(path).then((result) => {
      if (active) setPreview(result);
    });
    return () => {
      active = false;
    };
  }, [previews, resource, path]);

  const text = resource ? pdfCardText(path, resource.title, resource.pages ?? preview?.pages ?? null) : null;
  const label = text?.label;
  useLayoutEffect(() => {
    if (!label) return;
    host.setAttribute("aria-label", label);
    return () => host.removeAttribute("aria-label");
  }, [host, label]);
  if (!text) return null;
  return (
    <>
      <span className="recense-pdf-picture" aria-hidden="true">
        {preview !== undefined && <PagePicture preview={preview} />}
      </span>
      <span className="recense-pdf-details">
        <span className="recense-pdf-title" dir="auto">
          {text.heading}
        </span>
        {text.name && (
          <span className="recense-pdf-name" dir="auto">
            {text.name}
          </span>
        )}
        <span>{text.summary}</span>
      </span>
    </>
  );
}
