import type { RevisionView } from "@recense/contract";
import type { ComponentProps, ReactNode } from "react";
import { docView, type ReadingDoc, readingDocs } from "../../lib/doc-view.ts";
import type { SavedDraft } from "../../lib/drafts.ts";
import { readingPositionKey } from "../../lib/reading-position.ts";
import type { PassageJump } from "../../lib/use-link-landing.ts";
import { type IntentState, useReadingPosition } from "../../lib/use-reading-position.ts";
import type { ReadingEntry } from "../../lib/use-reading-trail.ts";
import type { ReviewSearch } from "../../router.tsx";
import type { ThreadJump } from "../reading/BlockThreads.tsx";
import { DocView } from "../reading/DocView.tsx";
import type { HtmlNavigation } from "../reading/HtmlDocFrame.tsx";
import { Writeup } from "../reading/Writeup.tsx";
import { ThreadList } from "../threads/ThreadList.tsx";

export function ReviewReading({
  reviewId,
  revision,
  tab,
  onResume,
  htmlNavigation,
  resolvedBlockId,
  jump,
  composingPath,
  resumedBlockId,
  activeThreadId,
  addressedThreadId,
  threadJump,
  search,
  phone,
  openDoc,
  targeted,
  onOpenDoc,
  onCurrentTopic,
  onNote,
  code,
  visible,
  intentState,
  entry,
  back,
  onHeading,
  preservePosition,
  returning,
  headingTarget,
  visit,
  depthSlot,
  facts,
}: {
  reviewId: string;
  revision: RevisionView;
  tab: string;
  onResume: (draft: SavedDraft) => void;
  htmlNavigation?: HtmlNavigation;
  jump?: PassageJump;
  resolvedBlockId?: string;
  composingPath?: string;
  resumedBlockId?: string;
  activeThreadId?: string;
  addressedThreadId?: string;
  threadJump?: ThreadJump;
  search: ReviewSearch;
  phone: boolean;
  openDoc?: ReadingDoc;
  targeted: boolean;
  onOpenDoc: (doc: ReadingDoc) => void;
  onCurrentTopic?: (slug: string | undefined) => void;
  onNote: (id: string) => void;
  code?: ComponentProps<typeof Writeup>["code"];
  visible: boolean;
  intentState: () => IntentState;
  entry: ReadingEntry;
  back?: { title: string; go: () => void };
  onHeading: (id: string) => void;
  preservePosition: boolean;
  returning: boolean;
  headingTarget?: string;
  visit: unknown;
  facts?: ReactNode;
  depthSlot?: HTMLElement | null;
}) {
  useReadingPosition({
    storageKey: readingPositionKey(
      reviewId,
      tab,
      tab === "docs" ? (openDoc?.path ?? "") : "",
      revision.seq,
      docView(openDoc, search.view) ?? (openDoc?.kind === "html" ? "original" : "reading"),
    ),
    selector: tab === "comments" ? '[id^="thread-"]' : '[id^="block-"], [id^="html-doc-"]',
    active:
      visible &&
      !(tab === "docs" && (openDoc?.kind === "html" || openDoc?.kind === "source" || openDoc?.kind === "pdf")),
    preserve: preservePosition,
    entry,
    doc: tab === "docs" ? openDoc : undefined,
    intentState,
  });
  const props = {
    reviewId,
    revision: revision.seq,
    resolvedBlockId,
    threads: revision.threads,
    changedBlocks: revision.changedBlocks,
    topics: revision.topics,
    activeThreadId,
    threadJump,
  };
  if (tab === "comments")
    return (
      <ThreadList
        {...props}
        writeup={revision.writeup}
        writeupEmpty={revision.writeupEmpty}
        main={revision.main}
        docs={revision.docs}
        files={revision.files}
        search={search}
        addressedThreadId={addressedThreadId}
        phone={phone}
        onResume={onResume}
      />
    );
  if (tab === "docs")
    return (
      <DocView
        {...props}
        entry={entry}
        returning={returning}
        headingTarget={headingTarget}
        visit={visit}
        docs={readingDocs(revision)}
        openDoc={openDoc}
        repoUrl={revision.repoUrl}
        issueRefs={revision.issueRefs}
        search={search}
        targeted={targeted}
        onHeading={onHeading}
        back={back}
        onOpenDoc={onOpenDoc}
        navigation={htmlNavigation}
        jump={jump}
        composingPath={composingPath}
        resumedBlockId={resumedBlockId}
      />
    );
  return (
    <Writeup
      facts={facts}
      depthSlot={depthSlot}
      {...props}
      writeup={revision.writeup}
      docs={revision.docs}
      changedSince={revision.changedSince}
      files={revision.files}
      meta={revision}
      search={search}
      phone={phone}
      visible={visible}
      resumedBlockId={resumedBlockId}
      onCurrentTopic={onCurrentTopic}
      onNote={onNote}
      code={code}
    />
  );
}
