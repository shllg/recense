import { type FileView, OTHER_TOPIC, type RevisionView } from "@recense/contract";
import { useMemo, useRef } from "react";
import { countsByPlace, opinionLabel, type ThreadCounts } from "../../lib/contributors.ts";
import { plural } from "../../lib/count.ts";
import { diffGroups, pathOrder } from "../../lib/diff-groups.ts";
import { lineTotals } from "../../lib/diff-totals.ts";
import { resolveFile } from "../../lib/resolve-file.ts";
import { rankedTopics } from "../../lib/topics.ts";
import { useShortcut } from "../../lib/use-shortcut.tsx";
import { useViewedShortcut, type ViewedShortcut } from "../../lib/viewed-shortcut.ts";
import { FileStatusMark } from "../diff/FileStatusMark.tsx";
import { LineTotals } from "../diff/LineTotals.tsx";
import { type DiffCounts, useFileOrder } from "../diff/presentation.ts";
import { ThreadCount } from "../diff/ThreadCount.tsx";
import { TopicRank } from "../status/TopicRank.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { TopicViewedMark, ViewedMark } from "./ViewedMark.tsx";

export function FilesView({
  revision,
  counts,
  onViewed,
  onNavigate,
}: {
  revision: RevisionView;
  counts: ReadonlyMap<string, DiffCounts>;
  onViewed: (paths: string[], viewed: boolean) => void;
  onNavigate: (file: FileView) => void;
}) {
  const [order, setOrder, saving] = useFileOrder();
  const groups = diffGroups(revision);
  const orderedFiles = useMemo(
    () => pathOrder(revision.files.filter((file) => file.role === "diff")),
    [revision.files],
  );
  const root = useRef<HTMLDivElement>(null);
  const currentMark = () => {
    const focused = document.activeElement;
    if (!focused || !root.current?.contains(focused)) return null;
    const mark = focused.closest(".em-files-row")?.querySelector<HTMLButtonElement>(".em-viewed-mark");
    return mark && !mark.disabled ? mark : null;
  };
  const viewedShortcut = useViewedShortcut(currentMark);
  useShortcut(
    "file.toggleViewed",
    () => {
      const mark = currentMark();
      if (!mark) return false;
      mark.click();
      return true;
    },
    { priority: 10 },
  );
  const ranks = new Map(
    rankedTopics([...groups.values()].map(({ topic }) => topic)).map(({ topic, rank }) => [topic.slug, rank]),
  );
  const files = revision.files.filter((file) => file.role === "diff");
  const viewed = files.filter((file) => file.viewed === "viewed").length;
  const threads = countsByPlace(revision.threads, ({ placement }) =>
    placement.status === "placed" ? resolveFile(files, placement.location)?.id : undefined,
  );
  return (
    <div ref={root} className="em-files-view">
      <div className="em-files-order">
        <SegmentedControl
          size="sm"
          label="File order"
          value={order}
          onChange={(value) => setOrder(value === "path" ? "path" : "topics")}
          options={[
            {
              value: "topics",
              label: "Topics",
              disabled: saving,
              title: saving ? "Wait until the comment is saved" : undefined,
            },
            {
              value: "path",
              label: "A to Z",
              disabled: saving,
              title: saving ? "Wait until the comment is saved" : undefined,
            },
          ]}
        />
      </div>
      {order === "path" ? (
        <section className="em-files-group" aria-label="Files A to Z">
          {orderedFiles.map((file) => (
            <FileRow
              key={file.id}
              file={file}
              viewedShortcut={viewedShortcut}
              count={counts.get(file.id)}
              threads={threads.get(file.id)}
              onViewed={onViewed}
              onNavigate={onNavigate}
            />
          ))}
        </section>
      ) : (
        [...groups.values()].map(({ topic, files }) => {
          const done = files.filter((file) => file.viewed === "viewed").length;
          const rank = ranks.get(topic.slug);
          const title = topic.slug === OTHER_TOPIC.slug ? "Other files" : topic.title;
          return (
            <section key={topic.slug} className="em-files-group" aria-label={title}>
              <div className="em-files-group__head">
                {rank ? <TopicRank rank={rank} /> : <span aria-hidden="true">··</span>}
                <h3 className="em-files-group__title">{title}</h3>
                <LineTotals counts={lineTotals(files, counts)} />
                <span className="em-files-group__count">
                  {done}/{files.length}
                </span>
                <TopicViewedMark slug={topic.slug} title={title} />
              </div>
              {files.map((file) => (
                <FileRow
                  key={file.id}
                  file={file}
                  viewedShortcut={viewedShortcut}
                  count={counts.get(file.id)}
                  threads={threads.get(file.id)}
                  onViewed={onViewed}
                  onNavigate={onNavigate}
                />
              ))}
            </section>
          );
        })
      )}
      <div className="em-files-progress">
        <progress className="em-files-progress__bar" value={viewed} max={files.length || 1} aria-label="Files viewed" />
        <span>
          {viewed} of {files.length} viewed
        </span>
      </div>
    </div>
  );
}

function FileRow({
  file,
  count,
  viewedShortcut,
  threads,
  onViewed,
  onNavigate,
}: {
  file: FileView;
  count?: DiffCounts;
  viewedShortcut: ViewedShortcut;
  threads?: ThreadCounts;
  onViewed: (paths: string[], viewed: boolean) => void;
  onNavigate: (file: FileView) => void;
}) {
  const slash = file.path.lastIndexOf("/");
  return (
    <div className="em-files-row" data-viewed={file.viewed}>
      <button
        type="button"
        className="em-files-row__main"
        aria-label={[
          `Open diff for ${file.path}`,
          file.status?.replaceAll("-", " "),
          count && `${count.additions} added, ${count.deletions} removed`,
          threads?.all && `${threads.all} ${plural(threads.all, "thread")}`,
          threads?.opinions && opinionLabel(threads.opinions),
        ]
          .filter(Boolean)
          .join(", ")}
        onClick={() => onNavigate(file)}
      >
        <FileStatusMark status={file.status} />
        <span className="em-files-row__path" title={file.path}>
          <bdi>
            <span className="em-files-row__dir">{file.path.slice(0, slash + 1)}</span>
            {file.path.slice(slash + 1)}
          </bdi>
        </span>
        <span className="em-files-row__counts">
          {count ? (
            <>
              <span className="text-diff-add-fg">+{count.additions}</span>
              <span className="text-diff-del-fg">−{count.deletions}</span>
            </>
          ) : null}
        </span>
        <ThreadCount counts={threads} />
      </button>
      <ViewedMark
        fileId={file.id}
        shortcut={viewedShortcut}
        state={file.viewed}
        viewedOn={file.viewedOn}
        label={file.path}
        onToggle={() => onViewed([file.path], file.viewed !== "viewed")}
      />
    </div>
  );
}
