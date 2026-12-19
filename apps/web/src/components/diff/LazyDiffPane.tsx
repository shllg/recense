import type { ReactNode } from "react";
import { LazyPane, type PaneLoader } from "../ui/LazyPane.tsx";
import type { DiffPaneProps } from "./DiffPane.tsx";

const loadDiff = () => import("./DiffPane.tsx");

export function LazyDiffPane({
  load = loadDiff,
  focusBar,
  ...props
}: DiffPaneProps & { load?: PaneLoader<DiffPaneProps>; focusBar?: ReactNode }) {
  return (
    <>
      {focusBar}
      <LazyPane load={load} loading="Loading diff…" error="Could not load the diff." paneProps={props} />
    </>
  );
}
