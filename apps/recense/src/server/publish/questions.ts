import { createHash } from "node:crypto";
import {
  effectiveQuestionOptions,
  LIMITS,
  NEEDS_YOU_OPTIONS,
  NEEDS_YOU_PATH,
  type NeedsYouItem,
  needsYouQuestionType,
  type PublishRequest,
  parseQuestionSet,
  publishItemKind,
  questionFingerprint,
  type RenderedBlock,
} from "@recense/contract";
import { ApiError } from "../http/errors.ts";
import { WorkTimeout } from "./executor.ts";
import { checkPublishSignal } from "./lifecycle.ts";
import type { Executor, WorkResult } from "./work.ts";

export async function revisionQuestionRows(
  set: Awaited<ReturnType<typeof renderQuestionSet>>,
  renderedBytes: number,
  items: NeedsYouItem[] = [],
) {
  const paths = new Map<string, string>();
  if (set) for (const row of set.rows) paths.set(row.questionId, set.path);
  let viewBytes = renderedBytes + (set?.viewBytes ?? 0);
  const occurrences = new Map<string, number>();
  const rows = [];
  for (const [position, { kind, text: prompt }] of items.entries()) {
    const occurrence = (occurrences.get(prompt) ?? 0) + 1;
    occurrences.set(prompt, occurrence);
    const base = `needs-you-${createHash("sha256").update(prompt).digest("hex").slice(0, 16)}`;
    const questionId = occurrence === 1 ? base : `${base}-${occurrence}`;
    if (paths.has(questionId)) throw new ApiError("invalid_request");
    paths.set(questionId, NEEDS_YOU_PATH);
    // The read adds this field to the stored rendering. A closed question needs one more byte.
    viewBytes += Buffer.byteLength(`,"question":${JSON.stringify({ id: questionId, open: false })}`);
    const type = needsYouQuestionType(kind);
    const options = type === "text" ? [] : [...NEEDS_YOU_OPTIONS];
    const fingerprint = await questionFingerprint({ id: questionId, prompt, type }, options);
    rows.push({ questionId, position, prompt, type, options, fingerprint, needsYou: kind });
  }
  if (viewBytes > LIMITS.renderedBytesPerRevision) throw new ApiError("too_large");
  return { rows: [...(set?.rows ?? []), ...rows], paths };
}

export async function renderQuestionSet(
  input: PublishRequest,
  execute: Executor,
  read: (hash: string) => Promise<ArrayBuffer | Uint8Array>,
  put: (bytes: Buffer, blockCount: number) => Promise<string>,
  budget: { count: number; bytes: number },
  signal?: AbortSignal,
  onRendered?: (bytes: number) => void,
) {
  const setFile = input.files.find((file) => file.role === "questions");
  if (!setFile?.newBlob) return;
  const source = new Uint8Array(await read(setFile.newBlob));
  let set: ReturnType<typeof parseQuestionSet>;
  if (source.byteLength > LIMITS.questionSetBytes) throw new ApiError("too_large");
  try {
    set = parseQuestionSet(source, new Set(input.topics.map((t) => t.slug)), publishItemKind(input));
  } catch (error) {
    const field =
      error instanceof Error && "issues" in error && Array.isArray(error.issues)
        ? error.issues[0]?.path?.join(".")
        : undefined;
    throw new ApiError("invalid_request", { kind: "question_field", field: field || "questions" });
  }
  let { count, bytes } = budget;
  const beforeQuestions = bytes;
  const markdown = async (source: string | undefined, section: string) => {
    if (source === undefined) return undefined;
    let result: WorkResult;
    try {
      result = await execute({ kind: "question-markdown", source, section, repoUrl: input.repoUrl });
    } catch (error) {
      checkPublishSignal(signal);
      throw new ApiError(error instanceof WorkTimeout ? "too_large" : "invalid_request");
    }
    if (result.kind !== "question-markdown") throw new Error("Missing question rendering");
    count += result.count;
    if (count > LIMITS.blocksPerRevision || bytes + result.bytes.byteLength > LIMITS.renderedBytesPerRevision)
      throw new ApiError("too_large");
    bytes += result.bytes.byteLength;
    return JSON.parse(Buffer.from(result.bytes).toString()) as RenderedBlock[];
  };
  const intro = await markdown(set.intro, "qs");
  const questions = [];
  const rows = [];
  for (const [position, question] of set.questions.entries()) {
    const { context, ...fields } = question;
    questions.push({ ...fields, context: await markdown(context, `q-${question.id}`), open: true });
    rows.push({
      position,
      questionId: question.id,
      type: question.type,
      prompt: question.prompt,
      options: [...effectiveQuestionOptions(question)],
      fingerprint: await questionFingerprint(question),
    });
  }
  const encoded = Buffer.from(JSON.stringify({ version: 1, path: setFile.path, intro, questions }));
  onRendered?.(encoded.length);
  // Section bytes were charged while rendering to bound peak memory.
  bytes = beforeQuestions + encoded.length;
  if (bytes > LIMITS.renderedBytesPerRevision) throw new ApiError("too_large");
  return {
    path: setFile.path,
    sourceBlob: setFile.newBlob,
    renderedBlob: await put(encoded, count - budget.count),
    viewBytes: encoded.length + rows.length,
    rows,
  };
}
