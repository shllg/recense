import type { ItemTag } from "@recense/contract";
import { Link } from "@tanstack/react-router";
import { Fragment, useRef, useState } from "react";
import { plural } from "../lib/count.ts";
import { itemsTagLinkProps } from "../lib/item-query-url.ts";
import { Menu } from "./ui/Menu.tsx";
import { cn } from "./ui/utils.ts";

/** On a coarse pointer a tag link is at least 40 × 40 px (docs/ui.md sections 5 and 8); fine pointers keep the text look. */
export const tagTouchTarget =
  "[@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:min-w-10 [@media(pointer:coarse)]:items-center [@media(pointer:coarse)]:justify-center";

/** Row tags lift the hit area with negative margins so the row keeps its height. */
const rowTagTouchTarget = cn(tagTouchTarget, "[@media(pointer:coarse)]:-my-3");

/** Inline names on a compact surface, with one menu for the rest. */
export function TagLinks({ tags, limit }: { tags: ItemTag[]; limit: number }) {
  const more = tags.slice(limit);
  return (
    <>
      {tags.slice(0, limit).map((tag, index) => (
        <Fragment key={tag.id}>
          {index > 0 && <span aria-hidden="true"> · </span>}
          <Link
            {...itemsTagLinkProps(tag)}
            className={cn("pointer-events-auto truncate rounded-sm text-inherit hover:text-fg-1", rowTagTouchTarget)}
          >
            <bdi>{tag.name}</bdi>
          </Link>
        </Fragment>
      ))}
      {more.length > 0 && <MoreTags tags={more} />}
    </>
  );
}

function MoreTags({ tags }: { tags: ItemTag[] }) {
  const [open, setOpen] = useState(false);
  const touchPress = useRef(false);
  return (
    <Menu
      open={open}
      onOpenChange={setOpen}
      label={`${tags.length} more ${plural(tags.length, "tag")}`}
      trigger={
        <button
          type="button"
          onPointerDown={(event) => {
            touchPress.current = event.pointerType === "touch" && event.button === 0;
            // A touch can still become a row swipe. Open only on the resulting tap.
            if (touchPress.current) event.preventDefault();
          }}
          onClick={(event) => {
            if (touchPress.current && event.detail > 0) setOpen(true);
          }}
          className={cn("pointer-events-auto shrink-0 rounded-sm hover:bg-hover hover:text-fg-1", rowTagTouchTarget)}
        >
          +{tags.length}
        </button>
      }
      items={tags.map((tag) => ({
        label: tag.name,
        asChild: true,
        children: (
          <Link {...itemsTagLinkProps(tag)}>
            <bdi className="truncate">{tag.name}</bdi>
          </Link>
        ),
      }))}
    />
  );
}
