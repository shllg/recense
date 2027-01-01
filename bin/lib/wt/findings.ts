import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { checkText } from "../../../scripts/check-public.ts";
import { renderTriagePage } from "./findings-page.ts";
import { findingAnchor, findingLines, sha256 } from "./findings-source.ts";
import {
  type AnchoredInput,
  type CodeFinding,
  type Finding,
  type FindingInput,
  isCodeFinding,
  isNoteKind,
  KINDS,
  PRIORITIES,
  STATES,
} from "./findings-types.ts";
import { run, runBytes } from "./proc.ts";
import { isFindingId, readRegistry, stateDir, withStateLock } from "./registry.ts";
import { GIT_BASE, type Repo } from "./repo.ts";
import { branchName, commitSha, readFileBytes, readTextFile, WtError } from "./validate.ts";

export type { Finding, FindingInput } from "./findings-types.ts";

const INPUT_KEYS = ["title", "detail", "kind", "severity", "size", "source"];
const OPTIONAL_KEYS = ["path", "line", "rule"];
const HASH = /^[0-9a-f]{64}$/;
const CONTROLS = /\p{Cc}/u;
const BLOB = /^[0-9a-f]{40}$/;
type Store = "findings" | "groom";

export interface FindingFilters {
  state?: string;
  triage?: string;
  kind?: string;
  path?: string;
}

type FixableFinding = CodeFinding & { kind: Exclude<CodeFinding["kind"], "security">; size: "small" };
export type BundleFinding = Pick<FixableFinding, Exclude<keyof FindingInput, "source"> | "id" | "commit" | "createdAt">;
type ListedFinding = Finding & { orphaned: boolean; seen: number };

export type FindingResolution = { fixed: string } | { dismissed: string } | { stale: true };
type ClaimOwner = { branch: string; worktree: string };

function invalid(field: string): never {
  throw new WtError(2, `Invalid finding ${field}.`);
}

function storageError(store: Store = "findings"): never {
  const label = store === "groom" ? "Groom" : "Finding";
  throw new WtError(1, `${label} storage is unreadable, corrupt or symlinked. Nothing was changed.`);
}

function object(value: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) invalid("object");
  if (required.some((key) => !Object.hasOwn(value, key))) invalid("fields");
  if (Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))) invalid("fields");
  return value as Record<string, unknown>;
}

function checkedText(value: unknown, field: string, max: number, multiline = false): string {
  if (typeof value !== "string") invalid(field);
  const length = [...value].length;
  if (length < 1 || length > max || /\p{Cf}/u.test(value)) invalid(field);
  if (CONTROLS.test(multiline ? value.replace(/[\n\t]/g, "") : value)) invalid(field);
  if (!multiline && /[\u2028\u2029]/u.test(value)) invalid(field);
  publicText(value, field);
  return value;
}

function publicText(value: string, field: string): void {
  const hit = checkText(value, field, { terms: [], allowed: [], notes: [] }, { lineExemptions: false })[0];
  if (hit) throw new WtError(2, hit);
}

function choice<T extends string>(value: unknown, choices: readonly T[], field: string): T {
  if (typeof value !== "string" || !choices.includes(value as T)) invalid(field);
  return value as T;
}

function inputPath(value: unknown): string {
  if (
    typeof value !== "string" ||
    [...value].length > 300 ||
    value.includes("\\") ||
    CONTROLS.test(value) ||
    /[\p{Cf}\u2028\u2029]/u.test(value) ||
    value.split("/").some((part) => part === "" || part === "." || part === "..")
  )
    invalid("path");
  publicText(value, "path");
  return value;
}

function validInputPath(value: unknown): value is string {
  try {
    inputPath(value);
    return true;
  } catch {
    return false;
  }
}

function sourceTag(value: unknown, field: string): string {
  const tag = checkedText(value, field, 40);
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(tag)) invalid(field);
  return tag;
}

function checkedBranch(value: unknown): string {
  return branchName(checkedText(value, "source branch", 63));
}

function parseInput(value: unknown): FindingInput {
  const data = object(value, INPUT_KEYS, OPTIONAL_KEYS);
  const source = object(data.source, ["kind"], ["branch", "round", "pass"]);
  let parsedSource: FindingInput["source"];
  if (source.kind === "review") {
    object(source, ["kind", "branch", "round"]);
    parsedSource = {
      kind: "review",
      branch: checkedBranch(source.branch),
      round: sourceTag(source.round, "source round"),
    };
  } else if (source.kind === "groom") {
    object(source, ["kind", "pass"]);
    parsedSource = { kind: "groom", pass: sourceTag(source.pass, "source pass") };
  } else invalid("source kind");
  publicText(parsedSource.kind, "source kind");
  const result: Omit<FindingInput, "path" | "line"> = {
    title: checkedText(data.title, "title", 120),
    detail: checkedText(data.detail, "detail", 4000, true),
    kind: choice(data.kind, KINDS, "kind"),
    severity: choice(data.severity, ["high", "medium", "low"], "severity"),
    size: choice(data.size, ["small", "large"], "size"),
    source: parsedSource,
  };
  if (Object.hasOwn(data, "rule")) {
    result.rule = checkedText(data.rule, "rule", 80);
    if (!/^[a-z0-9-]+$/.test(result.rule)) invalid("rule");
  }
  const hasPath = Object.hasOwn(data, "path");
  const hasLine = Object.hasOwn(data, "line");
  if (hasPath !== hasLine) invalid("place: give both path and line");
  if (!hasPath) {
    if (!isNoteKind(result.kind)) invalid("place: path and line are required");
    return { ...result, kind: result.kind };
  }
  const path = inputPath(data.path);
  if (typeof data.line !== "number" || !Number.isSafeInteger(data.line) || data.line < 1) invalid("line");
  return { ...result, path, line: data.line };
}

function findingId(value: string): string {
  if (!isFindingId(value)) invalid("id");
  return value;
}

function timestamp(value: unknown): void {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value)
    invalid("timestamp");
}

function claimTarget(value: unknown): ClaimOwner {
  const data = object(value, ["branch", "worktree"]);
  const branch = checkedBranch(data.branch);
  const worktree = data.worktree;
  if (
    typeof worktree !== "string" ||
    worktree.length < 1 ||
    [...worktree].length > 4096 ||
    !isAbsolute(worktree) ||
    CONTROLS.test(worktree) ||
    /[\p{Cf}\u2028\u2029]/u.test(worktree)
  )
    invalid("worktree");
  // Local worktrees may live under a real home path; refuse every other check-public hit.
  const hits = checkText(worktree, "claim worktree", { terms: [], allowed: [], notes: [] }, { lineExemptions: false });
  const hit = hits.find((hit) => hit !== "claim worktree: real home path");
  if (hit) throw new WtError(2, hit);
  return { branch, worktree };
}

function fingerprint(input: FindingInput, anchor?: string): string {
  const parts = [input.path ?? "", input.kind, input.rule ?? "", anchor ?? ""];
  if (isNoteKind(input.kind)) parts.push(input.title);
  return sha256(parts.join("\n"));
}

function parseStored(value: unknown, id: string): Finding {
  const data = object(
    value,
    [...INPUT_KEYS, "version", "id", "fingerprint", "commit", "state", "createdAt"],
    [...OPTIONAL_KEYS, "anchor", "approval", "claim", "resolution", "sightings"],
  );
  const input = parseInput(
    Object.fromEntries(
      [...INPUT_KEYS, ...OPTIONAL_KEYS].filter((key) => Object.hasOwn(data, key)).map((key) => [key, data[key]]),
    ),
  );
  if (data.version !== 1 || data.id !== id) invalid("record");
  let anchor: string | undefined;
  if (input.path !== undefined) {
    if (typeof data.anchor !== "string" || !HASH.test(data.anchor)) invalid("anchor");
    anchor = data.anchor;
  } else if (Object.hasOwn(data, "anchor")) invalid("anchor");
  if (data.fingerprint !== fingerprint(input, anchor) || id !== `f-${String(data.fingerprint).slice(0, 12)}`)
    invalid("fingerprint");
  commitSha(data.commit as string);
  timestamp(data.createdAt);
  if (Object.hasOwn(data, "sightings")) {
    if (!Array.isArray(data.sightings) || !data.sightings.length) invalid("sightings");
    for (const value of data.sightings) {
      const sighting = object(value, ["at"], ["branch"]);
      timestamp(sighting.at);
      if (Object.hasOwn(sighting, "branch")) checkedBranch(sighting.branch);
    }
  }
  if (Object.hasOwn(data, "approval")) {
    const approval = object(data.approval, ["priority", "at"]);
    choice(approval.priority, PRIORITIES, "priority");
    timestamp(approval.at);
  }
  const state = choice(data.state, STATES, "state");
  if (state === "claimed") {
    const claim = object(data.claim, ["branch", "worktree", "at"]);
    claimTarget({ branch: claim.branch, worktree: claim.worktree });
    timestamp(claim.at);
  } else if (Object.hasOwn(data, "claim")) invalid("claim");
  if (state === "fixed" || state === "dismissed" || state === "stale") {
    const resolution = object(
      data.resolution,
      state === "fixed" ? ["at", "commit"] : state === "dismissed" ? ["at", "reason"] : ["at"],
    );
    timestamp(resolution.at);
    if (state === "fixed") commitSha(resolution.commit as string);
    if (state === "dismissed") checkedText(resolution.reason, "dismissal reason", 200);
  } else if (Object.hasOwn(data, "resolution")) invalid("resolution");
  return data as unknown as Finding;
}

export function findingsDir(repo: Repo): string {
  return join(stateDir(repo), "findings");
}

/** lstat each component before descending; reads never create a directory. */
function storageDirectory(repo: Repo, create = false, store: Store = "findings"): boolean {
  try {
    if (!lstatSync(repo.commonDir).isDirectory()) storageError(store);
    for (const path of [stateDir(repo), join(stateDir(repo), store)]) {
      let entry = lstatSync(path, { throwIfNoEntry: false });
      if (!entry) {
        if (!create) return false;
        try {
          mkdirSync(path, { mode: 0o700 });
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        }
        entry = lstatSync(path);
      }
      if (!entry.isDirectory()) storageError(store);
      if (create) chmodSync(path, 0o700);
    }
    return true;
  } catch {
    return storageError(store);
  }
}

function readFindingIfPresent(repo: Repo, id: string): Finding | undefined {
  if (!storageDirectory(repo)) return undefined;
  try {
    return parseStored(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(readFileBytes(join(findingsDir(repo), `${id}.json`))),
      ),
      id,
    );
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    return storageError();
  }
}

function readFinding(repo: Repo, id: string, missingCode: 1 | 2 = 1): Finding {
  const finding = readFindingIfPresent(repo, id);
  if (!finding) throw new WtError(missingCode, "Unknown finding.");
  return finding;
}

function stageFile(directory: string, id: string, content: string | Buffer, temps: Set<string>): string {
  const temp = join(directory, `.${id}.${randomBytes(12).toString("hex")}.tmp`);
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  temps.add(temp);
  try {
    writeFileSync(fd, content);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return temp;
}

function replaceFile(directory: string, name: string, content: string): void {
  const temps = new Set<string>();
  try {
    const temp = stageFile(directory, name, content, temps);
    renameSync(temp, join(directory, name));
    temps.delete(temp);
  } finally {
    for (const temp of temps) unlinkSync(temp);
  }
}

function writeFindings(repo: Repo, findings: Finding[]): void {
  storageDirectory(repo, true);
  const temps = new Set<string>();
  const renamed: { id: string; path: string; previous: Buffer | null }[] = [];
  let failed = false;
  let restored = true;
  try {
    // Preserve the original bytes, including whitespace, for a failed batch's rollback.
    const staged = findings.map((finding) => {
      const path = join(findingsDir(repo), `${finding.id}.json`);
      const previous = lstatSync(path, { throwIfNoEntry: false }) ? readFileBytes(path) : null;
      const content = `${JSON.stringify(finding, null, 2)}\n`;
      // Repeated sightings must never grow a record beyond the reader's limit.
      if (Buffer.byteLength(content) > 1024 * 1024) storageError();
      const temp = stageFile(findingsDir(repo), finding.id, content, temps);
      return { id: finding.id, path, previous, temp };
    });
    for (const record of staged) {
      renameSync(record.temp, record.path);
      temps.delete(record.temp);
      renamed.push(record);
    }
  } catch {
    failed = true;
    for (const record of renamed.reverse()) {
      try {
        if (record.previous === null) unlinkSync(record.path);
        else {
          const temp = stageFile(findingsDir(repo), record.id, record.previous, temps);
          renameSync(temp, record.path);
          temps.delete(temp);
        }
      } catch {
        restored = false;
      }
    }
  } finally {
    for (const temp of temps) {
      try {
        unlinkSync(temp);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
          failed = true;
          restored = false;
        }
      }
    }
  }
  if (failed) {
    if (!restored) throw new WtError(1, "Some findings may have changed; run `bin/findings list`.");
    storageError();
  }
}

function mutate<T>(repo: Repo, fn: () => T, store: Store = "findings"): T {
  // Check the storage folder before even writing a lock in its parent.
  storageDirectory(repo, false, store);
  try {
    return withStateLock(repo, store, fn);
  } catch (e) {
    if (e instanceof WtError) throw e;
    return storageError(store);
  }
}

function gitOptions(repo: Repo) {
  return { cwd: repo.callerTop ?? process.cwd(), gitNoLazyFetch: true };
}

function gitResult(code: number, failureCode: 1 | 2, message: string): void {
  if (code === 127) throw new WtError(69, "Git is unavailable.");
  if (code !== 0) throw new WtError(failureCode, message);
}

function headCommit(repo: Repo): string {
  const result = run("git", [...GIT_BASE, "rev-parse", "HEAD"], gitOptions(repo));
  gitResult(result.code, 1, "Could not read HEAD.");
  return commitSha(result.stdout.trim());
}

function anchorAt(repo: Repo, commit: string, path: string, lineNumber: number): string {
  const tree = runBytes(
    "git",
    [...GIT_BASE, "--literal-pathspecs", "ls-tree", "-z", "--full-tree", commit, "--", path],
    gitOptions(repo),
  );
  gitResult(tree.code, 2, "Could not read finding path at HEAD.");
  const entry = /^(100644|100755) blob ([0-9a-f]{40})\t([^\0]+)\0$/.exec(tree.stdout.toString("utf8"));
  if (!entry || entry[3] !== path) invalid("path: expected a regular file tracked at HEAD");
  const blob = runBytes("git", [...GIT_BASE, "cat-file", "blob", entry[2] as string], gitOptions(repo));
  gitResult(blob.code, 2, "Could not read finding blob at HEAD.");
  let lines: string[];
  try {
    lines = findingLines(blob.stdout);
  } catch {
    invalid("path: expected UTF-8");
  }
  const line = lines[lineNumber - 1];
  if (line === undefined) invalid("line");
  return findingAnchor(line);
}

export function addFinding(repo: Repo, value: unknown): { id: string; created: boolean } {
  const input = parseInput(value);
  return mutate(repo, () => {
    const commit = headCommit(repo);
    const record: AnchoredInput =
      input.path === undefined ? input : { ...input, anchor: anchorAt(repo, commit, input.path, input.line) };
    const hash = fingerprint(input, record.anchor);
    const id = `f-${hash.slice(0, 12)}`;
    storageDirectory(repo, true);
    if (lstatSync(join(findingsDir(repo), `${id}.json`), { throwIfNoEntry: false })) {
      if (readFinding(repo, id).fingerprint !== hash) storageError();
      return { id, created: false };
    }
    writeFindings(repo, [
      {
        ...record,
        version: 1,
        id,
        fingerprint: hash,
        commit,
        state: "open",
        createdAt: new Date().toISOString(),
      },
    ]);
    return { id, created: true };
  });
}

function seenCount(finding: Finding): number {
  return 1 + (finding.sightings?.length ?? 0);
}

export function repeatFinding(repo: Repo, id: string): { added: boolean; seen: number } {
  findingId(id);
  let branch: string | undefined;
  if (repo.callerTop !== repo.mainRoot) {
    if (!repo.callerBranch) throw new WtError(1, "Cannot record a repeat from a worktree with a detached HEAD.");
    branch = checkedBranch(repo.callerBranch);
  }
  return mutate(repo, () => {
    const finding = readFinding(repo, id);
    if (branch !== undefined) {
      // Only a new branch starts counting again. A new worktree can still belong to the same change.
      const entry = readRegistry(repo).worktrees[branch];
      const createdAt = entry?.newBranch === true ? entry.createdAt : undefined;
      const start = typeof createdAt === "string" ? Date.parse(createdAt) : Number.NaN;
      const sameRun = (name: string | undefined, at: string) =>
        name === branch && (!Number.isFinite(start) || Date.parse(at) >= start);
      if (
        (finding.source.kind === "review" && sameRun(finding.source.branch, finding.createdAt)) ||
        finding.sightings?.some((sighting) => sameRun(sighting.branch, sighting.at))
      )
        return { added: false, seen: seenCount(finding) };
    }
    const at = new Date().toISOString();
    finding.sightings ??= [];
    finding.sightings.push(branch === undefined ? { at } : { at, branch });
    writeFindings(repo, [finding]);
    return { added: true, seen: seenCount(finding) };
  });
}

function isOrphaned(finding: Finding): boolean {
  if (!finding.claim) return false;
  try {
    return !statSync(finding.claim.worktree).isDirectory();
  } catch (e) {
    if (!["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "")) storageError();
    return true;
  }
}

function listedFinding(finding: Finding): ListedFinding {
  return { ...finding, orphaned: isOrphaned(finding), seen: seenCount(finding) };
}

export function showFinding(repo: Repo, id: string): ListedFinding {
  return listedFinding(readFinding(repo, findingId(id)));
}

/** Read under the findings lock. Report each unreadable record skipped by the listing. */
function readStoredFindings(repo: Repo, onSkipped?: (message: string) => void): Finding[] {
  if (!storageDirectory(repo)) return [];
  let names: string[];
  try {
    names = readdirSync(findingsDir(repo));
  } catch {
    return storageError();
  }
  const findings: Finding[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -5);
    if (!isFindingId(id)) {
      onSkipped?.("Skipped a finding file with an invalid name.");
      continue;
    }
    try {
      findings.push(readFinding(repo, id));
    } catch {
      storageDirectory(repo);
      onSkipped?.(`Skipped unreadable finding ${id}.`);
    }
  }
  return findings;
}

function triageStatus(finding: Finding): "approved" | "untriaged" | undefined {
  if (!isCodeFinding(finding)) return undefined;
  if (finding.approval) return "approved";
  if (finding.state === "open") return "untriaged";
}

export function listFindings(
  repo: Repo,
  filters: FindingFilters = {},
  onSkipped?: (message: string) => void,
): ListedFinding[] {
  if (filters.state !== undefined) choice(filters.state, STATES, "state");
  if (filters.triage !== undefined) choice(filters.triage, ["approved", "untriaged"], "triage");
  if (filters.kind !== undefined) choice(filters.kind, KINDS, "kind");
  if (filters.path !== undefined) inputPath(filters.path);
  if (!storageDirectory(repo)) return [];
  const findings = withStateLock(repo, "findings", () => readStoredFindings(repo, onSkipped));
  return findings
    .filter(
      (finding) =>
        (filters.state === undefined || finding.state === filters.state) &&
        (filters.triage === undefined || filters.triage === triageStatus(finding)) &&
        (filters.kind === undefined || finding.kind === filters.kind) &&
        (filters.path === undefined || finding.path === filters.path || finding.path?.startsWith(`${filters.path}/`)),
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map(listedFinding);
}

export function writeTriagePage(repo: Repo): { page: string | null; key: string; findings: string[] } {
  if (repo.callerTop !== repo.mainRoot)
    throw new WtError(2, "Only the main checkout writes the triage page. Nothing was changed.");
  const key = `e-triage-${sha256(realpathSync(repo.mainRoot)).slice(0, 12)}`;
  const open = listFindings(repo, { state: "open" }, (message) => process.stderr.write(`${message}\n`));
  const directory = join(repo.mainRoot, ".wt");
  const folderError = "The main checkout's .wt must be a real folder. Nothing was changed.";
  const rendered = renderTriagePage(repo, open);
  if (rendered) {
    try {
      mkdirSync(directory, { mode: 0o700 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw new WtError(2, folderError);
    }
  }
  const entry = lstatSync(directory, { throwIfNoEntry: false });
  if (entry?.isDirectory() === false || (!entry && rendered)) throw new WtError(2, folderError);
  if (!rendered) return { page: null, key, findings: [] };
  replaceFile(directory, "triage.md", rendered.markdown);
  return { page: join(directory, "triage.md"), key, findings: rendered.ids };
}

export function checkedFindingIds(ids: string[]): string[] {
  if (ids.length === 0) invalid("ids");
  return [...new Set(ids.map(findingId))];
}

function triageIds(repo: Repo, ids: string[], action: "approves" | "skips"): string[] {
  if (repo.callerTop !== repo.mainRoot)
    throw new WtError(2, `Only the main checkout ${action} findings. Nothing was changed.`);
  const validIds = checkedFindingIds(ids);
  if (validIds.length !== ids.length) invalid("ids: duplicates");
  return validIds;
}

function isFixable(finding: Finding): finding is FixableFinding {
  return isCodeFinding(finding) && finding.kind !== "security" && finding.size === "small";
}

const NOT_FIXABLE = "/e-fix does not take security or large findings, follow-ups or retro notes.";

export function approveFindings(repo: Repo, ids: string[], priority: unknown): void {
  const validIds = triageIds(repo, ids, "approves");
  const checkedPriority = choice(priority, PRIORITIES, "priority");
  mutate(repo, () => {
    const approval = { priority: checkedPriority, at: new Date().toISOString() };
    const findings = validIds.map((id) => {
      const finding = readFinding(repo, id);
      if (finding.state !== "open") throw new WtError(1, `Finding ${id} is claimed or resolved. Nothing was changed.`);
      if (!isFixable(finding)) throw new WtError(2, `${NOT_FIXABLE} Nothing was changed.`);
      return { ...finding, approval };
    });
    writeFindings(repo, findings);
  });
}

export function skipFindings(repo: Repo, ids: string[]): void {
  const validIds = triageIds(repo, ids, "skips");
  mutate(repo, () => {
    const resolution = { at: new Date().toISOString(), reason: "skipped by the owner in triage" };
    const findings = validIds.map((id) => {
      const finding = readFinding(repo, id);
      if (!isCodeFinding(finding))
        throw new WtError(2, "Follow-ups and retro notes are outside triage. Nothing was changed.");
      if (finding.state !== "open" || finding.approval)
        throw new WtError(1, `Finding ${id} is claimed, resolved or approved. Nothing was changed.`);
      return { ...finding, state: "dismissed" as const, resolution };
    });
    writeFindings(repo, findings);
  });
}

function requireFindingApproval(finding: Finding): void {
  if (!finding.approval)
    throw new WtError(2, `Finding ${finding.id} is not approved for fixing. Run /e-triage first. Nothing was changed.`);
}

export function readBundleFindings(repo: Repo, ids: string[]): BundleFinding[] {
  return checkedFindingIds(ids).map((id) => {
    const finding = readFinding(repo, id, 2);
    if (finding.state !== "open") throw new WtError(3, `Finding ${id} is already claimed or resolved.`);
    if (!isFixable(finding)) throw new WtError(2, `Cannot bundle finding ${id}. ${NOT_FIXABLE}`);
    requireFindingApproval(finding);
    return finding;
  });
}

export function claimFindings(repo: Repo, ids: string[], target: ClaimOwner): void {
  const validIds = checkedFindingIds(ids);
  const claim = { ...claimTarget(target), at: new Date().toISOString() };
  mutate(repo, () => {
    const findings = validIds.map((id) => readFinding(repo, id));
    if (findings.some((finding) => !isFixable(finding))) throw new WtError(1, `${NOT_FIXABLE} Nothing was changed.`);
    if (findings.some((finding) => finding.state !== "open"))
      throw new WtError(1, "Only open findings can be claimed. Nothing was changed.");
    for (const finding of findings) requireFindingApproval(finding);
    writeFindings(
      repo,
      findings.map((finding) => ({ ...finding, state: "claimed", claim })),
    );
  });
}

function refuseClaimOwner(): never {
  throw new WtError(1, "A worktree may only resolve or release findings it claimed. Nothing was changed.");
}

export function callerOwner(repo: Repo): ClaimOwner | undefined {
  if (repo.callerTop === repo.mainRoot) return undefined;
  if (!repo.callerBranch || !repo.callerTop) return refuseClaimOwner();
  return { branch: repo.callerBranch, worktree: repo.callerTop };
}

/** Called under the findings lock, before writing any member of a batch. */
function findingToSettle(repo: Repo, id: string, owner?: ClaimOwner): Finding {
  if (!owner) return readFinding(repo, id);
  const finding = readFindingIfPresent(repo, id);
  if (finding?.state === "claimed" && finding.claim?.branch === owner.branch) {
    try {
      if (realpathSync(finding.claim.worktree) === realpathSync(owner.worktree)) return finding;
    } catch {
      // A missing or unreadable path cannot establish ownership.
    }
  }
  return refuseClaimOwner();
}

export function releaseFindings(repo: Repo, ids: string[], owner?: ClaimOwner): void {
  const validIds = checkedFindingIds(ids);
  mutate(repo, () => {
    const findings = validIds.map((id) => findingToSettle(repo, id, owner));
    if (findings.some((finding) => finding.state !== "claimed"))
      throw new WtError(1, "Only claimed findings can be released. Nothing was changed.");
    writeFindings(repo, findings.map(reopened));
  });
}

function reopened(finding: Finding): Finding {
  delete finding.claim;
  return { ...finding, state: "open" };
}

export function releaseOrphanedClaim(
  repo: Repo,
  id: string,
  seen: NonNullable<Finding["claim"]>,
  isLocked: (worktree: string) => boolean,
): boolean {
  findingId(id);
  return mutate(repo, () => {
    const finding = readFindingIfPresent(repo, id);
    const claim = finding?.claim;
    if (finding?.state !== "claimed" || !claim) return false;
    if (claim.branch !== seen.branch || claim.worktree !== seen.worktree || claim.at !== seen.at) return false;
    if (!isOrphaned(finding) || isLocked(claim.worktree)) return false;
    writeFindings(repo, [reopened(finding)]);
    return true;
  });
}

export function resolveMergedFindings(repo: Repo, ids: string[], target: ClaimOwner, commit: string): string[] {
  commitSha(commit);
  const owner = claimTarget(target);
  const validIds = checkedFindingIds(ids);
  return mutate(repo, () => {
    const findings = validIds
      .map((id) => readFinding(repo, id))
      .filter(
        (finding) =>
          finding.state === "claimed" &&
          finding.claim?.branch === owner.branch &&
          finding.claim.worktree === owner.worktree,
      );
    if (!findings.length) return [];
    const resolution = { at: new Date().toISOString(), commit };
    for (const finding of findings) {
      delete finding.claim;
      finding.state = "fixed";
      finding.resolution = resolution;
    }
    writeFindings(repo, findings);
    return findings.map((finding) => finding.id).sort();
  });
}

export function resolveFinding(repo: Repo, id: string, value: FindingResolution, owner?: ClaimOwner): void {
  findingId(id);
  const resolution = object(value, [], ["fixed", "dismissed", "stale"]);
  if (Object.keys(resolution).length !== 1) invalid("resolution");
  let state: "fixed" | "dismissed" | "stale";
  const detail: NonNullable<Finding["resolution"]> = { at: new Date().toISOString() };
  if (Object.hasOwn(resolution, "fixed")) {
    if (owner || repo.callerTop !== repo.mainRoot)
      throw new WtError(
        2,
        "A fixer's merge records its findings as fixed. A worktree cannot resolve a finding as fixed. Nothing was changed.",
      );
    state = "fixed";
    detail.commit = commitSha(resolution.fixed as string);
  } else if (Object.hasOwn(resolution, "dismissed")) {
    state = "dismissed";
    detail.reason = checkedText(resolution.dismissed, "dismissal reason", 200);
  } else {
    state = "stale";
    if (resolution.stale !== true) invalid("resolution");
  }
  const caller = owner ?? callerOwner(repo);
  mutate(repo, () => {
    const finding = findingToSettle(repo, id, caller);
    if (finding.state !== "open" && finding.state !== "claimed")
      throw new WtError(1, "The finding is already resolved.");
    if (detail.commit) {
      const result = run("git", [...GIT_BASE, "cat-file", "-t", detail.commit], gitOptions(repo));
      gitResult(result.code, 2, "The fixed commit does not exist.");
      if (result.stdout.trim() !== "commit") invalid("fixed commit");
    }
    delete finding.claim;
    writeFindings(repo, [{ ...finding, state, resolution: detail }]);
  });
}

interface GroomVisit {
  blob: string;
  at: string;
  findings: number;
}

function groomCandidates(repo: Repo): Map<string, string> {
  const opts = { cwd: repo.mainRoot, gitNoLazyFetch: true };
  const message = "Could not read HEAD of the main checkout.";
  const head = run("git", [...GIT_BASE, "rev-parse", "HEAD"], opts);
  gitResult(head.code, 1, message);
  const commit = head.stdout.trim();
  if (!BLOB.test(commit)) throw new WtError(1, message);
  const tree = runBytes("git", [...GIT_BASE, "ls-tree", "-r", "-z", "--full-tree", commit], opts);
  gitResult(tree.code, 1, message);
  const candidates = new Map<string, string>();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (let start = 0; start < tree.stdout.length; ) {
    const end = tree.stdout.indexOf(0, start);
    if (end === -1) throw new WtError(1, message);
    const entry = tree.stdout.subarray(start, end);
    start = end + 1;
    const tab = entry.indexOf(9);
    if (tab === -1) throw new WtError(1, message);
    const header = /^(100644|100755) blob ([0-9a-f]{40})$/.exec(entry.subarray(0, tab).toString("ascii"));
    if (!header) continue;
    let path: string;
    try {
      path = decoder.decode(entry.subarray(tab + 1));
    } catch {
      continue;
    }
    if (!validInputPath(path) || path.startsWith("-") || path.includes("'")) continue;
    const parts = path.split("/");
    if (
      parts.at(-1) === "pnpm-lock.yaml" ||
      ["apps/recense/drizzle/", "docs/images/", "docs/vendor/"].some((prefix) => path.startsWith(prefix)) ||
      parts.slice(0, -1).includes("fixtures") ||
      /\.(png|jpg|jpeg|gif|webp|ico|svg|woff|woff2|ttf)$/i.test(path)
    )
      continue;
    candidates.set(path, header[2] as string);
  }
  return candidates;
}

function groomFindingsCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 10000;
}

function readVisits(repo: Repo): Map<string, GroomVisit> {
  const visits = new Map<string, GroomVisit>();
  if (!storageDirectory(repo, false, "groom")) return visits;
  try {
    const path = join(stateDir(repo), "groom", "visits.json");
    if (!lstatSync(path, { throwIfNoEntry: false })) return visits;
    const data = object(JSON.parse(readTextFile(path)), ["version", "visits"]);
    if (data.version !== 1 || typeof data.visits !== "object" || data.visits === null || Array.isArray(data.visits))
      storageError("groom");
    for (const [path, value] of Object.entries(data.visits)) {
      const visit = object(value, ["blob", "at", "findings"]);
      if (
        !validInputPath(path) ||
        typeof visit.blob !== "string" ||
        visit.blob.length !== 40 ||
        !BLOB.test(visit.blob) ||
        !groomFindingsCount(visit.findings)
      )
        storageError("groom");
      timestamp(visit.at);
      visits.set(path, { blob: visit.blob, at: visit.at as string, findings: visit.findings });
    }
    return visits;
  } catch {
    return storageError("groom");
  }
}

function writeVisits(repo: Repo, visits: Map<string, GroomVisit>): void {
  const content = `${JSON.stringify({ version: 1, visits: Object.fromEntries(visits) }, null, 2)}\n`;
  // Never write a file that the bounded reader would refuse on the next pass.
  if (Buffer.byteLength(content) > 1024 * 1024) storageError("groom");
  storageDirectory(repo, true, "groom");
  try {
    replaceFile(join(stateDir(repo), "groom"), "visits.json", content);
  } catch {
    storageError("groom");
  }
}

function pruneVisits(visits: Map<string, GroomVisit>, candidates: Map<string, string>): boolean {
  let dropped = false;
  for (const path of visits.keys()) {
    if (candidates.has(path)) continue;
    visits.delete(path);
    dropped = true;
  }
  return dropped;
}

export function groomNext(
  repo: Repo,
  count: number,
): { path: string; blob: string; reason: "new" | "changed" | "oldest" }[] {
  if (!Number.isSafeInteger(count) || count < 1 || count > 50) throw new WtError(2, "Invalid groom count.");
  return mutate(
    repo,
    () => {
      const candidates = groomCandidates(repo);
      const visits = readVisits(repo);
      if (pruneVisits(visits, candidates)) writeVisits(repo, visits);
      const ranked = [...candidates].map(([path, blob]) => {
        const visit = visits.get(path);
        const reason = !visit ? "new" : visit.blob !== blob ? "changed" : "oldest";
        return { path, blob, reason, at: visit ? Date.parse(visit.at) : 0 } as const;
      });
      const priority = { new: 0, changed: 1, oldest: 2 };
      ranked.sort(
        (a, b) =>
          priority[a.reason] - priority[b.reason] || a.at - b.at || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
      );
      return ranked.slice(0, count).map(({ path, blob, reason }) => ({ path, blob, reason }));
    },
    "groom",
  );
}

export function groomVisited(repo: Repo, path: string, blob: string, findings: number): void {
  if (!validInputPath(path)) throw new WtError(2, "Invalid groom path.");
  if (typeof blob !== "string" || blob.length !== 40 || !BLOB.test(blob)) throw new WtError(2, "Invalid groom blob.");
  if (!groomFindingsCount(findings)) throw new WtError(2, "Invalid groom findings count.");
  mutate(
    repo,
    () => {
      const candidates = groomCandidates(repo);
      if (!candidates.has(path)) throw new WtError(2, "The path is not a groom candidate at HEAD.");
      if (candidates.get(path) !== blob) throw new WtError(2, "The blob does not match HEAD for that path.");
      const visits = readVisits(repo);
      pruneVisits(visits, candidates);
      visits.set(path, { blob, at: new Date().toISOString(), findings });
      writeVisits(repo, visits);
    },
    "groom",
  );
}
