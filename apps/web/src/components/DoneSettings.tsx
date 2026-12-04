import { type DoneView, fuzzyQueryWords, LIMITS } from "@recense/contract";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { doneQuery } from "../api/queries.ts";
import { type InboxKind, inboxKindOptions } from "../lib/inbox-list.ts";
import { relativeTime } from "../lib/time.ts";
import { Button } from "./ui/Button.tsx";
import { SegmentedControl } from "./ui/SegmentedControl.tsx";
import { Select } from "./ui/Select.tsx";
import { TextField } from "./ui/TextField.tsx";

// The sections above load their own data and grow the page; a #done landing waits for them.
export function DoneSettings({ sectionsAboveSettled = true }: { sectionsAboveSettled?: boolean }) {
  const [search, setSearch] = useState("");
  const [q, setQuery] = useState("");
  const [kind, setKind] = useState<InboxKind>("");
  const [machine, setMachine] = useState("");
  const [project, setProject] = useState("");
  const tooManyWords = fuzzyQueryWords(search).length > LIMITS.doneQueryWords;
  useEffect(() => {
    if (tooManyWords) return;
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search, tooManyWords]);

  const done = useInfiniteQuery(
    doneQuery({
      q: q || undefined,
      kind: kind || undefined,
      machine: machine || undefined,
      project: project || undefined,
    }),
  );
  const first = done.data?.pages[0];
  const section = useRef<HTMLElement>(null);
  // A link to /settings#done lands here once the page above has settled; the browser's own jump
  // runs before this section exists.
  const loaded = first !== undefined && sectionsAboveSettled;
  useEffect(() => {
    if (loaded && window.location.hash === "#done") section.current?.scrollIntoView();
  }, [loaded]);
  // The facet lists outlive a failed request, so the selects stay usable.
  const [facets, setFacets] = useState<Pick<DoneView, "machines" | "projects">>({ machines: [], projects: [] });
  if (first && (first.machines !== facets.machines || first.projects !== facets.projects)) {
    setFacets({ machines: first.machines, projects: first.projects });
  }
  const { machines, projects } = facets;
  const items = done.isPlaceholderData ? [] : (done.data?.pages.flatMap((page) => page.items) ?? []);
  const filtered = Boolean(q || kind || machine || project);
  const clearFilters = () => {
    setSearch("");
    setQuery("");
    setKind("");
    setMachine("");
    setProject("");
  };
  const now = Date.now();
  return (
    <section ref={section} id="done" aria-labelledby="done-settings" className="mt-10">
      <h2 id="done-settings" className="mb-4 text-16 font-semibold">
        Done
      </h2>
      <div className="mb-4 flex flex-wrap items-end gap-2">
        <TextField
          label="Search done items"
          type="search"
          size="sm"
          className="min-w-0 flex-[1_1_16rem]"
          value={search}
          maxLength={LIMITS.doneQueryChars}
          error={tooManyWords ? `Use at most ${LIMITS.doneQueryWords} words.` : undefined}
          onChange={(event) => setSearch(event.target.value)}
        />
        <SegmentedControl
          label="Kind"
          size="sm"
          value={kind}
          options={inboxKindOptions}
          onChange={(value) => {
            if (value === "" || value === "review" || value === "publish") setKind(value);
          }}
        />
        {machines.length > 1 && (
          <Select
            aria-label="Machine"
            size="sm"
            className="min-w-0 max-w-full"
            value={machine}
            onChange={(event) => setMachine(event.target.value)}
            options={[
              { value: "", label: "All machines" },
              ...machines.map((origin) => ({ value: origin.id, label: origin.name })),
            ]}
          />
        )}
        {projects.length > 0 && (
          <Select
            aria-label="Project"
            dir="auto"
            size="sm"
            className="min-w-0 max-w-full"
            value={project}
            onChange={(event) => setProject(event.target.value)}
            options={[{ value: "", label: "All projects" }, ...projects.map((name) => ({ value: name, label: name }))]}
          />
        )}
      </div>
      <p role="status" className="sr-only">
        {first && !done.isPlaceholderData ? `Showing ${items.length} of ${first.total} done items.` : ""}
      </p>
      {(done.isPending || done.isPlaceholderData) && <p role="status">Loading done items…</p>}
      {done.isError && (
        <div>
          <p role="alert" className="text-14 text-fg-3">
            Could not load done items.{" "}
            <Button size="sm" onClick={() => void done.refetch()}>
              Try again
            </Button>
          </p>
          {filtered && (
            <Button className="mt-2" onClick={clearFilters}>
              Clear filters
            </Button>
          )}
        </div>
      )}
      {first && !done.isError && !done.isPlaceholderData && items.length === 0 && (
        <div>
          <p className="text-14 text-fg-3">{filtered ? "No done item matches." : "No done items."}</p>
          {filtered && (
            <Button className="mt-2" onClick={clearFilters}>
              Clear filters
            </Button>
          )}
        </div>
      )}
      {items.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {items.map((item) => (
            <li key={item.id}>
              <Link
                to="/r/$reviewId"
                params={{ reviewId: item.id }}
                search={{ rev: item.newestRevision }}
                className="block rounded-lg border border-line-1 px-3 py-2 text-fg-2 no-underline hover:bg-raised"
              >
                <p className="m-0 truncate text-14 font-medium text-fg-1" dir="auto">
                  {item.title}
                </p>
                <p className="m-0 break-words text-13 text-fg-3 md:truncate">
                  <bdi>{item.origin.name}</bdi>
                  {item.project !== null && (
                    <>
                      {" "}
                      · <bdi>{item.project}</bdi>
                    </>
                  )}
                  {" · "}
                  {item.state === "approved" ? "Approved" : "Retired"} · {relativeTime(item.updatedAt, now)}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {!done.isPlaceholderData && done.hasNextPage && (
        <>
          <p className="mt-2 text-14 text-fg-3">
            Showing {items.length} of {first?.total}.
          </p>
          <Button disabled={done.isFetching} onClick={() => void done.fetchNextPage()}>
            Show older
          </Button>
        </>
      )}
    </section>
  );
}
