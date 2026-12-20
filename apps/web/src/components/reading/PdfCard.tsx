import { FileText } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { plural } from "../../lib/count.ts";
import { docTitle } from "../../lib/doc-navigation.ts";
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

  const title = resource ? docTitle(resource) : "";
  const pages = resource?.pages ?? preview?.pages;
  const count = pages ? `${pages} ${plural(pages, "page")}` : "";
  useLayoutEffect(() => {
    if (!title) return;
    host.setAttribute("aria-label", `Open PDF ${title}${count ? `, ${count}` : ""}`);
    return () => host.removeAttribute("aria-label");
  }, [host, title, count]);
  if (!resource) return null;
  const filename = path.split("/").at(-1);
  return (
    <>
      <span className="recense-pdf-picture" aria-hidden="true">
        {preview !== undefined && <PagePicture preview={preview} />}
      </span>
      <span className="recense-pdf-details">
        <span className="recense-pdf-title" dir="auto">
          {title}
        </span>
        {filename !== title && (
          <span className="recense-pdf-name" dir="auto">
            {filename}
          </span>
        )}
        <span>PDF{count && ` · ${count}`}</span>
      </span>
    </>
  );
}
