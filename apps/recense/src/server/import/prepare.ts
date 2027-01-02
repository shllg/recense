import { randomUUID } from "node:crypto";
import {
  DEFAULT_MODE,
  diffImageBlobs,
  docViewOf,
  type ImportBundle,
  importPublishInput,
  importRowCount,
  indexImportBundle,
  isPdfPath,
  isPlainAccept,
  LIMITS,
  NEEDS_YOU_PATH,
  needsYouCount,
  offersChoice,
  PDF_HEAD_BYTES,
  PublishRequest,
  publishItemKind,
  recordingContainerError,
  tallyPicks,
  writeupIsEmpty,
} from "@recense/contract";
import { decodeText } from "@recense/core";
import { and, eq } from "drizzle-orm";
import { choicesForWrite } from "../../db/repo/questions.ts";
import {
  blobs,
  changedBlocks as changedTable,
  placements as placementTable,
  revisionQuestions,
} from "../../db/schema.ts";
import type { AppDeps } from "../app.ts";
import { ApiError } from "../http/errors.ts";
import { answerReserve, commentTargetReserve, envelopeBytes, jsonBytes, pickReserve } from "../mailbox/payload.ts";
import { yieldToLoop } from "../pacing.ts";
import { changeWork, type PreviousDocRow } from "../publish/changed.ts";
import { countDiffFiles, createDiffCountBudget } from "../publish/counts.ts";
import { workerExecutor } from "../publish/executor.ts";
import { IMAGE_HEAD_BYTES } from "../publish/image-size.ts";
import { abortable } from "../publish/lifecycle.ts";
import { checkPdfSignatures, checkRecordingSignatures, fileMediaType } from "../publish/media.ts";
import { memoizedHeads, ownerHead } from "../publish/media-head.ts";
import { resolveNoteRanges } from "../publish/notes.ts";
import { renderQuestionSet, revisionQuestionRows } from "../publish/questions.ts";
import { renderRevision } from "../publish/render.ts";
import type { Executor, WorkResult } from "../publish/work.ts";
import { derivedRowBytes } from "./bytes.ts";
import { checkImportSignal } from "./lifecycle.ts";
import { type ImportPlacement, importPlacements } from "./placements.ts";

/** No database writes: even a late validation failure leaves no imported rows or blob metadata. */
export async function prepareImport(
  ownerId: string,
  bundle: ImportBundle,
  deps: AppDeps,
  signal?: AbortSignal,
  counting = { budget: createDiffCountBudget(), now: () => performance.now() },
) {
  checkImportSignal(signal);
  const index = indexImportBundle(bundle);
  let rowCount = importRowCount(bundle);
  let derivedBytes = 0;
  const addDerivedBytes = (bytes: number) => {
    derivedBytes += bytes;
    if (derivedBytes > LIMITS.importDerivedBytes) throw new ApiError("too_large");
  };
  const addRows = (count: number) => {
    rowCount += count;
    if (rowCount > LIMITS.importRows) throw new ApiError("invalid_request");
  };
  addRows(0);
  let renderedBytes = 0;
  const onRendered = (bytes: number) => {
    if (renderedBytes + bytes > LIMITS.importRenderedBytes) throw new ApiError("too_large");
    renderedBytes += bytes;
  };
  const placements: ImportPlacement[] = [];
  const changedBlocks: (typeof changedTable.$inferInsert)[] = [];

  const hashes = new Set(
    [
      ...bundle.files.flatMap((f) => [f.oldBlob, f.newBlob, f.renderedBlob]),
      ...(bundle.diffImages ?? []).map((row) => row.blob),
      ...bundle.writeups.flatMap((w) => [w.sourceBlob, w.renderedBlob]),
    ].filter((hash): hash is string => hash !== null),
  );
  const sizes = await deps.db.read(async (q) => {
    const sizes = new Map<string, number>();
    for (const hash of hashes) {
      checkImportSignal(signal);
      const row = await q
        .select({ size: blobs.size })
        .from(blobs)
        .where(and(eq(blobs.ownerId, ownerId), eq(blobs.sha256, hash)))
        .get();
      if (!row) throw new ApiError("blob_missing");
      sizes.set(hash, row.size);
    }
    return sizes;
  });
  const place = importPlacements(sizes);
  const staged = new Map<string, number>();
  const holds: string[] = [];
  const current = new Map<string, Buffer>();
  const read = async (hash: string): Promise<ArrayBuffer> => {
    checkImportSignal(signal);
    const size = staged.get(hash);
    const bytes =
      current.get(hash) ??
      (size === undefined ? await deps.blobs.get(ownerId, hash) : await deps.blobs.readStaged(hash, size));
    if (!bytes) throw new ApiError("blob_missing");
    return Uint8Array.from(bytes).buffer;
  };
  // Heads are keyed by SHA-256, so one memoized head stays valid across revisions although `current` is cleared.
  const openHead = ownerHead(deps.blobs, ownerId, signal);
  const heads = memoizedHeads(async (hash) => {
    checkImportSignal(signal);
    const size = staged.get(hash);
    const own = current.get(hash);
    if (own) return Uint8Array.from(own.subarray(0, IMAGE_HEAD_BYTES)).buffer;
    if (size === undefined) return openHead(hash);
    const head = (await deps.blobs.readStaged(hash, size))?.slice(0, IMAGE_HEAD_BYTES).buffer;
    if (!head) throw new ApiError("blob_missing");
    return head as ArrayBuffer;
  });
  const put = async (bytes: Buffer) => {
    checkImportSignal(signal);
    const { sha256: hash, size } = deps.blobs.stage(bytes);
    // Every stage call holds the file once; the import releases each hold.
    holds.push(hash);
    if (!staged.has(hash)) addRows(1);
    staged.set(hash, size);
    current.set(hash, bytes);
    return hash;
  };
  const worker = deps.publishExecutor ? undefined : workerExecutor();
  const run = deps.publishExecutor ?? worker;
  if (!run) throw new Error("Missing renderer");
  const execute: Executor = (work) => abortable(signal, () => run(work));
  const stop = () => {
    void worker?.close();
  };
  signal?.addEventListener("abort", stop, { once: true });
  type QuestionRows = Awaited<ReturnType<typeof revisionQuestionRows>>["rows"];
  const rendered = new Map<
    string,
    Pick<
      Awaited<ReturnType<typeof renderRevision>>,
      "sourceBlob" | "renderedBlob" | "docBlobs" | "metadata" | "sourceBlobs" | "sourceMetadata" | "pdfMetadata"
    > & { questionSet?: Awaited<ReturnType<typeof renderQuestionSet>>; questions: QuestionRows }
  >();
  type QuestionRow = QuestionRows[number];
  // A file can reuse a removed row's id. Keep their option histories separate.
  const questionKey = (id: string, row: boolean) => (row ? `row:${id}` : id);
  const versions = new Map<string, QuestionRow & { firstSeq: number }>();
  const askRevisions = new Set<string>();
  const empty = new Map<string, boolean>();
  const decisionCounts = new Map<string, number | null>();
  const counted = new Map<string, Awaited<ReturnType<typeof countDiffFiles>>>();
  try {
    const targetReserves = new Map<string, number>();
    const pickBudgets = new Map<string, number>();
    const answered = new Set<string>();
    const newest = bundle.revisions.at(-1);
    let approvalComments = 0;
    let approvalBytes = 0;
    let checkedComments = 0;
    for (const send of bundle.sends) {
      const comments = index.commentsBySend.get(send.id) ?? [];
      let bytes = envelopeBytes + (send.instruction?.trim() ? jsonBytes(send.instruction) + 1 : 0);
      for (const comment of comments) {
        const thread = index.threads.get(comment.threadId);
        if (!thread) throw new ApiError("invalid_request");
        let targetBytes = targetReserves.get(thread.id);
        if (targetBytes === undefined) {
          targetBytes = commentTargetReserve(thread.target);
          targetReserves.set(thread.id, targetBytes);
        }
        bytes += targetBytes + jsonBytes(comment.body) - 2 + answerReserve(comment.body, comment.answer);
        if (bytes > LIMITS.handoffBytes) throw new ApiError("too_large");
        if (index.picksBySend.size && comment.answer && thread.target.kind === "question")
          answered.add(`${send.revisionId}:${thread.target.questionId}`);
        if (++checkedComments % 500 === 0) await yieldToLoop("import-prepare-comments");
      }
      // Import requeues unconfirmed deliveries, including approvals set aside by a Go.
      const pending =
        send.deliveryId === null
          ? send.setAsideAt === null
          : index.deliveries.get(send.deliveryId)?.confirmedAt === null;
      if (pending && send.kind === "approve" && send.revisionId === newest?.id) {
        approvalComments += comments.length;
        approvalBytes += bytes - envelopeBytes;
      }
      if (pending && send.kind === "go") {
        bytes += approvalBytes;
        if (comments.length + approvalComments > LIMITS.commentsPerHandoff || bytes > LIMITS.handoffBytes)
          throw new ApiError("too_large");
      }
      const followed = index.picksBySend.get(send.id);
      if (followed) {
        // A later answer may override a pick. An earlier revision's answer doesn't block it.
        for (const [id, group] of Map.groupBy(followed, (pick) => pick.questionId))
          if (answered.has(`${send.revisionId}:${id}`) || !tallyPicks(group).agreed)
            throw new ApiError("invalid_request");
        pickBudgets.set(send.id, LIMITS.handoffBytes - bytes);
      }
    }
    let previous: { renderedBlob: string; docs: PreviousDocRow[] } | undefined;
    const writeupSources = new Map<string, Extract<WorkResult, { kind: "writeup-source" }>>();
    const checkedSources = new Set<string>();
    let previousSourceHash: string | undefined;
    let previousMedia: string[] = [];
    const revisionsToCount: { id: string; files: PublishRequest["files"] }[] = [];
    const htmlPartBudget = { count: 0, exhausted: false, limit: LIMITS.htmlPartsPerImport };
    for (const revision of bundle.revisions) {
      checkImportSignal(signal);
      current.clear();
      const rows = index.revisions.get(revision.id);
      const writeup = rows?.writeups[0];
      if (!writeup) throw new ApiError("invalid_request");
      if ((sizes.get(writeup.sourceBlob) ?? 0) > LIMITS.publishJsonBytes) throw new ApiError("too_large");
      // Retain only sources named by this revision and its immediate predecessor.
      for (const hash of writeupSources.keys())
        if (hash !== writeup.sourceBlob && hash !== previousSourceHash) writeupSources.delete(hash);
      previousSourceHash = writeup.sourceBlob;
      let source = writeupSources.get(writeup.sourceBlob);
      if (!source) {
        try {
          const result = await execute({ kind: "writeup-source", bytes: await read(writeup.sourceBlob) });
          if (result.kind !== "writeup-source") throw new ApiError("invalid_request");
          source = result;
          writeupSources.set(writeup.sourceBlob, source);
        } catch (error) {
          checkImportSignal(signal);
          if (error instanceof ApiError) throw error;
          throw new ApiError("invalid_request");
        }
      }
      // The worker already validated the full WriteupInput, including deviations and its byte budget.
      // Historical deviations need no current relation: later publishes may have cleared or changed it.
      const { deviations, ...writeupInput } = source.source;
      const parsed = PublishRequest.safeParse(
        importPublishInput(bundle, revision.id, writeupInput, source.meta, source.mediaPins),
      );
      if (!parsed.success) throw new ApiError("invalid_request");
      const input = parsed.data;
      if (deviations !== undefined) input.writeup.deviations = deviations;
      // importPublishInput restores the original declaration for PublishRequest validation.
      // Keep the hash for rendering, but never probe or charge a removed file as live content.
      const removedMedia = new Map<string, string>();
      for (const file of input.files) {
        if (file.role !== "asset") continue;
        const hash = rows?.docPaths.get(file.path)?.removedBlob;
        if (hash) {
          removedMedia.set(file.path, hash);
          file.newBlob = null;
        }
      }
      const sources = new Set(
        input.files
          .flatMap((f) => [f.oldBlob, f.newBlob, ...diffImageBlobs(f.image)])
          .filter((s): s is string => s !== null),
      );
      const fileBytes = [...sources].reduce((total, hash) => total + (sizes.get(hash) ?? 0), 0);
      const writeupSourceLimit = LIMITS.revisionBytes - fileBytes;
      if ((sizes.get(writeup.sourceBlob) ?? 0) > writeupSourceLimit) throw new ApiError("too_large");
      for (const file of input.files) {
        for (const hash of diffImageBlobs(file.image))
          if ((sizes.get(hash) ?? 0) > LIMITS.assetBytes) throw new ApiError("too_large");
        const type = fileMediaType(file);
        const limit =
          file.role === "questions"
            ? LIMITS.questionSetBytes
            : file.role === "diff"
              ? LIMITS.diffSideBytes
              : file.role === "asset"
                ? LIMITS.assetBytes
                : type === "text/html"
                  ? LIMITS.htmlDocBytes
                  : LIMITS.markdownDocBytes;
        for (const hash of [file.oldBlob, file.newBlob])
          if (hash && (sizes.get(hash) ?? 0) > limit) throw new ApiError("too_large");
        if (file.role === "doc" && docViewOf(file) === "source" && file.newBlob && !checkedSources.has(file.newBlob)) {
          const bytes = await read(file.newBlob);
          try {
            decodeText(new Uint8Array(bytes));
            checkedSources.add(file.newBlob);
          } catch {
            throw new ApiError("invalid_request");
          }
        }
        if (file.assets) {
          const total = file.assets.reduce(
            (sum, path) => sum + (sizes.get(rows?.docPaths.get(path)?.newBlob ?? "") ?? 0),
            sizes.get(file.newBlob ?? "") ?? 0,
          );
          if (total > LIMITS.htmlDocWithAssetsBytes) throw new ApiError("too_large");
        }
      }
      await checkRecordingSignatures(input.files, ownerHead(deps.blobs, ownerId, signal, 8), recordingContainerError);
      await checkPdfSignatures(input.files, ownerHead(deps.blobs, ownerId, signal, PDF_HEAD_BYTES));
      await resolveNoteRanges(input.files, read, execute);
      revisionsToCount.push({ id: revision.id, files: input.files });
      // Keep only this revision's and its predecessor's writeup heads; doc heads are not retained.
      const media = input.files
        .filter((f) => f.role === "asset" && f.parent === undefined && !isPdfPath(f.path) && f.newBlob)
        .map((f) => f.newBlob as string);
      heads.keep([...media, ...previousMedia]);
      previousMedia = media;
      const result = await renderRevision(input, execute, read, heads.read, put, signal, onRendered, {
        needsYouQuestions: revision.needsYouQuestions,
        htmlParts: htmlPartBudget,
        removedMedia,
        mediaPinSizes: source.mediaPinSizes,
        writeupSourceLimit,
      });
      const questionSet = await renderQuestionSet(input, execute, read, put, result, signal, onRendered);
      if (revision.needsYouQuestions && !input.writeup.needsYou?.length) throw new ApiError("invalid_request");
      const questions = await revisionQuestionRows(
        questionSet,
        result.bytes,
        revision.needsYouQuestions ? input.writeup.needsYou : undefined,
      );
      if (!rows) throw new ApiError("invalid_request");
      if (previous) {
        const changed = await execute(await changeWork(result, previous.renderedBlob, previous.docs, read));
        if (changed.kind !== "changed") throw new ApiError("invalid_request");
        const packed = Buffer.from(changed.bytes).toString("utf8");
        let changedLines = 0;
        for (const line of packed ? packed.split("\n") : []) {
          addRows(1);
          const blockId = JSON.parse(line) as string;
          const row = { id: randomUUID(), ownerId, revisionId: revision.id, blockId };
          addDerivedBytes(derivedRowBytes(changedTable, row));
          changedBlocks.push(row);
          if (++changedLines % 500 === 0) await yieldToLoop("import-prepare-changed");
        }
      }
      previous = {
        renderedBlob: result.renderedBlob,
        docs: input.files
          .filter((file) => file.role === "doc")
          .map((file) => ({
            role: "doc" as const,
            path: file.path,
            newBlob: file.newBlob,
            mediaType: fileMediaType(file),
            renderedBlob: (docViewOf(file) === "source" ? result.sourceBlobs : result.docBlobs).get(file.path) ?? null,
            parts: result.metadata.get(file.path)?.parts ?? null,
          })),
      };
      for (const placement of await place(rows, { ...result, questions: questions.paths }, read, execute, signal)) {
        addDerivedBytes(derivedRowBytes(placementTable, { ...placement, ownerId }));
        placements.push(placement);
      }
      if (questionSet && publishItemKind(input) === "ask") askRevisions.add(revision.id);
      addRows(questions.rows.length);
      for (const row of questions.rows) {
        const key = `${questionKey(row.questionId, "needsYou" in row)}:${row.fingerprint}`;
        if (!versions.has(key)) versions.set(key, { ...row, firstSeq: revision.seq });
        addDerivedBytes(
          derivedRowBytes(revisionQuestions, {
            ownerId,
            reviewId: bundle.review.id,
            revisionId: revision.id,
            ...row,
          }),
        );
      }
      rendered.set(revision.id, {
        questionSet,
        questions: questions.rows,
        sourceBlob: result.sourceBlob,
        renderedBlob: result.renderedBlob,
        docBlobs: result.docBlobs,
        pdfMetadata: result.pdfMetadata,
        metadata: result.metadata,
        sourceBlobs: result.sourceBlobs,
        sourceMetadata: result.sourceMetadata,
      });
      empty.set(revision.id, writeupIsEmpty(input.writeup));
      decisionCounts.set(revision.id, needsYouCount(input.writeup));
    }
    if (bundle.review.approvedRevision && askRevisions.has(bundle.review.approvedRevision))
      throw new ApiError("invalid_request");
    if (
      newest &&
      askRevisions.has(newest.id) &&
      (bundle.review.state === "approved" || bundle.review.approvedRevision !== null)
    )
      throw new ApiError("invalid_request");
    for (const send of bundle.sends)
      if (askRevisions.has(send.revisionId) && (send.kind !== "go" || send.mode !== DEFAULT_MODE))
        throw new ApiError("invalid_request");
    const optionKey = (questionId: string, { id, label }: QuestionRow["options"][number]) =>
      JSON.stringify([questionId, id, label]);
    const unmatched = new Set<string>();
    const pickThreads = new Set<string>();
    // Both arrays become insertion order. The view reads threads, Take and Follow read comments.
    const threadOrder = new Map(bundle.threads.map((thread, i) => [thread.id, i]));
    const lastPickThread = new Map<string, number>();
    const followedPicks = new Set<string>();
    for (const comment of bundle.comments) {
      const pick = index.picksByComment.get(comment.id);
      if (pick) {
        const thread = index.threads.get(comment.threadId);
        const order = threadOrder.get(comment.threadId);
        const person = comment.contributorId && index.contributors.get(comment.contributorId);
        const created = thread && index.revisions.get(thread.createdRevisionId)?.row;
        const question =
          created && rendered.get(created.id)?.questionSet?.rows.find((q) => q.questionId === pick.questionId);
        const selected =
          question &&
          choicesForWrite(
            question,
            pick.choices.map(({ id }) => id),
          );
        if (
          !thread ||
          order === undefined ||
          !person ||
          !created ||
          !question ||
          !selected ||
          selected.fingerprint !== pick.fingerprint ||
          selected.choices.some(({ label }, i) => label !== pick.choices[i]?.label) ||
          pickThreads.has(thread.id)
        )
          throw new ApiError("invalid_request");
        const key = JSON.stringify([pick.questionId, person.name, person.label]);
        if (order <= (lastPickThread.get(key) ?? -1)) throw new ApiError("invalid_request");
        lastPickThread.set(key, order);
        pickThreads.add(thread.id);
        if (pick.sendId !== null) {
          const followedKey = `${pick.sendId}:${key}`;
          if (followedPicks.has(followedKey)) throw new ApiError("invalid_request");
          followedPicks.add(followedKey);
          const send = index.sends.get(pick.sendId);
          const sentOn = send && index.revisions.get(send.revisionId)?.row;
          const sentQuestion =
            sentOn && rendered.get(sentOn.id)?.questionSet?.rows.find((q) => q.questionId === pick.questionId);
          if (!sentOn || created.seq > sentOn.seq || sentQuestion?.fingerprint !== pick.fingerprint)
            throw new ApiError("invalid_request");
          const remaining =
            (pickBudgets.get(pick.sendId) ?? 0) -
            pickReserve({
              ...pick,
              id: comment.id,
              threadId: thread.id,
              state: thread.state,
              contributor: { name: person.name, label: person.label },
              prompt: question.prompt,
              type: question.type,
              questionChanged: false,
              reasonBytes: jsonBytes(comment.body) - 2,
            });
          if (remaining < 0) throw new ApiError("too_large");
          pickBudgets.set(pick.sendId, remaining);
        }
        continue;
      }
      const answer = comment.answer;
      if (!answer) continue;
      const target = index.threads.get(comment.threadId)?.target;
      if (target?.kind !== "question") throw new ApiError("invalid_request");
      const key = questionKey(target.questionId, target.path === NEEDS_YOU_PATH);
      const question = versions.get(`${key}:${answer.fingerprint}`);
      const all = [...answer.choices, ...(answer.dropped ?? [])];
      const ids = new Set(all.map((choice) => choice.id));
      if (!question) throw new ApiError("invalid_request");
      const needsYou = "needsYou" in question;
      if (
        all.length > LIMITS.questionOptions ||
        ids.size !== all.length ||
        // Only choices this version can restore count toward its pick limit.
        (question.type !== "many" &&
          all.filter((choice) => offersChoice(question.options, choice, needsYou)).length > 1) ||
        answer.choices.some((choice) => !offersChoice(question.options, choice, true))
      )
        throw new ApiError("invalid_request");
      for (const choice of answer.dropped ?? []) {
        const offered = question.options.find((option) => option.id === choice.id);
        if (!offered || (needsYou && offered.label !== choice.label)) unmatched.add(optionKey(key, choice));
        else if (offered.label !== choice.label) throw new ApiError("invalid_request");
      }
      if (comment.sendId !== null) {
        const send = index.sends.get(comment.sendId);
        const sentOn = send && index.revisions.get(send.revisionId)?.row.seq;
        if (sentOn === undefined || question.firstSeq > sentOn) throw new ApiError("invalid_request");
        if (
          send?.kind === "approve" &&
          !rendered
            .get(send.revisionId)
            ?.questions.some(
              (row) =>
                "needsYou" in row &&
                row.questionId === target.questionId &&
                row.fingerprint === answer.fingerprint &&
                isPlainAccept(comment, row.type === "yes-no" ? undefined : row.options),
            )
        )
          throw new ApiError("invalid_request");
      }
    }
    // Edits can retain options from other versions of the same question.
    // Check all such pairs in one pass, without scanning the history per comment.
    for (const row of versions.values()) {
      if (!unmatched.size) break;
      const key = questionKey(row.questionId, "needsYou" in row);
      for (const option of row.options) unmatched.delete(optionKey(key, option));
    }
    if (unmatched.size) throw new ApiError("invalid_request");
    // Spend the shared counting budget on the revision the reviewer opens first.
    for (const revision of revisionsToCount.reverse())
      counted.set(
        revision.id,
        await countDiffFiles(ownerId, revision.files, read, execute, signal, counting.budget, counting.now),
      );
    // Check even supplied derived references, which will never be served as trusted HTML.
    for (const hash of hashes) {
      checkImportSignal(signal);
      if (!(await deps.blobs.hasContent(ownerId, hash, sizes.get(hash) ?? 0))) throw new ApiError("blob_missing");
    }
    checkImportSignal(signal);
    return { staged, holds, rendered, empty, decisionCounts, counted, placements, changedBlocks, pickThreads };
  } catch (error) {
    deps.blobs.release(holds);
    throw error;
  } finally {
    signal?.removeEventListener("abort", stop);
    await worker?.close();
  }
}
