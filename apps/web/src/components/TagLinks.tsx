import type { ItemTag } from "@recense/contract";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { plural } from "../lib/count.ts";
import { itemsTagLinkProps } from "../lib/item-query-url.ts";
import { Menu } from "./ui/Menu.tsx";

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
            className="pointer-events-auto truncate rounded-sm text-inherit hover:text-fg-1"
          >
            <bdi>{tag.name}</bdi>
          </Link>
        </Fragment>
      ))}
      {more.length > 0 && (
        <Menu
          label={`${more.length} more ${plural(more.length, "tag")}`}
          trigger={
            <button type="button" className="pointer-events-auto shrink-0 rounded-sm hover:bg-hover hover:text-fg-1">
              +{more.length}
            </button>
          }
          items={more.map((tag) => ({
            label: tag.name,
            asChild: true,
            children: (
              <Link {...itemsTagLinkProps(tag)}>
                <bdi className="truncate">{tag.name}</bdi>
              </Link>
            ),
          }))}
        />
      )}
    </>
  );
}
