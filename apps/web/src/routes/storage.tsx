import { type MediaRemovalRequest, MediaRemovalResult, type StorageView } from "@recense/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { change } from "../api/client.ts";
import { mutationMessage } from "../api/mutations.ts";
import { storageQuery } from "../api/queries.ts";
import { AppFrame } from "../components/layout/AppFrame.tsx";
import { Button } from "../components/ui/Button.tsx";
import { Dialog } from "../components/ui/Dialog.tsx";
import { SegmentedControl } from "../components/ui/SegmentedControl.tsx";
import { Select } from "../components/ui/Select.tsx";
import { useToast } from "../components/ui/Toast.tsx";
import { formatBytes } from "../lib/bytes.ts";
import { plural } from "../lib/count.ts";
import { refreshMediaQueries, refreshQueries } from "../lib/query-refresh.ts";

const ages = [
  { value: "7", label: "Older than 1 week" },
  { value: "30", label: "Older than 1 month" },
  { value: "90", label: "Older than 3 months" },
  { value: "180", label: "Older than 6 months" },
  { value: "365", label: "Older than 1 year" },
];

function removalMessage({ files, bytes }: MediaRemovalResult, { kind, olderThanDays }: MediaRemovalRequest) {
  if (files) return `Removed ${files} ${plural(files, "file")} and freed ${formatBytes(bytes)}.`;
  if (bytes) return `Freed ${formatBytes(bytes)}.`;
  const suggestions = [];
  if (olderThanDays > 7) suggestions.push("a shorter age");
  if (kind !== "media") suggestions.push("All media");
  return suggestions.length ? `No files matched. Try ${suggestions.join(" or ")}.` : "No files matched.";
}

function FreeSpace() {
  const client = useQueryClient();
  const toast = useToast();
  const [kind, setKind] = useState<MediaRemovalRequest["kind"]>("recordings");
  const [age, setAge] = useState("30");
  const [confirm, setConfirm] = useState(false);
  const remove = useMutation({
    mutationFn: (body: MediaRemovalRequest) =>
      change("/api/v1/storage/media-removal", "POST", body, MediaRemovalResult),
    onSuccess: (result, request) => {
      setConfirm(false);
      toast.show({ tone: "success", title: removalMessage(result, request) });
      if (result.files || result.bytes) {
        void refreshMediaQueries(client);
        // The commit event may have arrived before a long cleanup finished.
        refreshQueries(client, [["storage"]], { settled: true });
      }
    },
    onError: (error) => toast.show({ tone: "danger", title: mutationMessage(error) }),
  });
  const ageLabel = ages.find((item) => item.value === age)?.label.toLowerCase();
  return (
    <section aria-labelledby="free-space" className="mt-8">
      <h2 id="free-space" className="text-16 font-semibold">
        Free space
      </h2>
      <p className="mt-1 text-14 text-fg-3">Remove recordings or images from older writeups on this server.</p>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <SegmentedControl
          label="Media to remove"
          className="[@media(any-pointer:coarse)]:*:min-h-(--touch-min)"
          value={kind}
          options={[
            { value: "recordings", label: "Recordings only" },
            { value: "media", label: "All media" },
          ]}
          onChange={(value) => setKind(value === "media" ? "media" : "recordings")}
        />
        <Select
          label="Writeup age"
          className="[@media(any-pointer:coarse)]:*:last:*:first:min-h-(--touch-min)"
          options={ages}
          value={age}
          onChange={(event) => setAge(event.target.value)}
        />
        <Button
          variant="danger"
          className="[@media(any-pointer:coarse)]:min-h-(--touch-min)"
          onClick={() => setConfirm(true)}
        >
          Remove…
        </Button>
      </div>
      <Dialog
        open={confirm}
        onOpenChange={(open) => {
          if (!remove.isPending) setConfirm(open);
        }}
        title={`Remove ${kind === "media" ? "images and recordings" : "recordings"} from writeups ${ageLabel}?`}
        description="A file goes only if every use of it is an older writeup, so two old writeups that share a file both lose it. A file stays while a newer writeup, a doc or a diff uses it. Reviews already moved to a hub keep their media. Captions, text, topics, comments and diffs stay. This cannot be undone."
        actions={
          <>
            <Button
              data-autofocus
              variant="ghost"
              className="[@media(any-pointer:coarse)]:min-h-(--touch-min)"
              disabled={remove.isPending}
              onClick={() => setConfirm(false)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              className="[@media(any-pointer:coarse)]:min-h-(--touch-min)"
              loading={remove.isPending}
              onClick={() => remove.mutate({ kind, olderThanDays: Number(age) })}
            >
              Remove
            </Button>
          </>
        }
      />
    </section>
  );
}

function DiskUse({ storage }: { storage: StorageView }) {
  const { files, databaseBytes, backupBytes, totalBytes, largestReviews } = storage;
  const rows = [
    ["Recordings", files.recordings],
    ["Images", files.images],
    ["Other review files", files.other],
    ["Database", databaseBytes],
    ["Update backups", backupBytes],
  ] as const;
  return (
    <>
      <section aria-labelledby="disk-use" className="mt-6">
        <h2 id="disk-use" className="text-16 font-semibold">
          Disk use on this server
        </h2>
        <p className="mt-1 text-24 font-semibold tabular-nums">{formatBytes(totalBytes)}</p>
        <dl className="mt-3 divide-y divide-line-1 text-14">
          {rows.map(([label, bytes]) => (
            <div key={label} className="flex items-center justify-between gap-3 py-1.5">
              <dt className="text-fg-2">{label}</dt>
              <dd className="shrink-0 tabular-nums">{formatBytes(bytes)}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section aria-labelledby="largest-reviews" className="mt-8">
        <h2 id="largest-reviews" className="text-16 font-semibold">
          Largest reviews
        </h2>
        <p className="mt-1 text-14 text-fg-3">A file shared by several reviews counts in each one.</p>
        {largestReviews.length === 0 && <p className="mt-2 text-14">No reviews yet.</p>}
        <ul className="mt-2 list-none divide-y divide-line-1 p-0 text-14">
          {largestReviews.map(({ id, title, bytes, binned }) => (
            <li key={id} className="flex min-h-(--touch-min) items-center justify-between gap-3">
              {binned ? (
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 py-1.5">
                  <bdi dir="auto" className="truncate">
                    {title}
                  </bdi>
                  <span className="text-12 text-fg-3">In the bin</span>
                </div>
              ) : (
                <Link
                  to="/r/$reviewId"
                  params={{ reviewId: id }}
                  className="flex min-h-(--touch-min) min-w-0 flex-1 items-center"
                >
                  <bdi dir="auto" className="truncate">
                    {title}
                  </bdi>
                </Link>
              )}
              <span className="shrink-0 tabular-nums">{formatBytes(bytes)}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

export function StoragePage() {
  const storage = useQuery(storageQuery());
  return (
    <AppFrame>
      <main className="relative min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[760px] px-5 pt-8 pb-20">
          <h1 className="text-24 font-semibold leading-(--lh-tight) tracking-(--tracking-tight)">Storage</h1>
          <p className="mt-1">
            <Link to="/settings">Settings</Link>
          </p>
          {storage.isPending && <p role="status">Loading disk use…</p>}
          {storage.isError && (
            <p role="alert">
              Could not load disk use. <Button onClick={() => void storage.refetch()}>Retry</Button>
            </p>
          )}
          {storage.data && (
            <>
              <DiskUse storage={storage.data} />
              <FreeSpace />
            </>
          )}
        </div>
      </main>
    </AppFrame>
  );
}
