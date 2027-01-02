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
import { branchName, commitSha, issueNumber, readFileBytes, WtError } from "./validate.ts";

export type { Finding, FindingInput } from "./findings-types.ts";

const INPUT_KEYS = ["title", "detail", "kind", "severity", "size", "source"];
const OPTIONAL_KEYS = ["path", "line", "rule"];
const RESOLUTION_KEYS = {
  fixed: ["at", "commit"],
  filed: ["at", "issue"],
  dismissed: ["at", "reason"],
  stale: ["at"],
};
const HASH = /^[0-9a-f]{64}$/;
const CONTROLS = /\p{Cc}/u;

export interface FindingFilters {
  state?: string;
  approved?: boolean;
  kind?: string;
  path?: string;
}

type FixableFinding = CodeFinding & { kind: Exclude<CodeFinding["kind"], "security">; size: "small" };
export type BundleFinding = Pick<FixableFinding, Exclude<keyof FindingInput, "source"> | "id" | "commit" | "createdAt">;
type ListedFinding = Finding & { orphaned: boolean; seen: number };

export type FindingResolution = { fixed: string } | { filed: string } | { dismissed: string } | { stale: true };
type ClaimOwner = { branch: string; worktree: string };

function invalid(field: string): never {
  throw new WtError(2, `Invalid finding ${field}.`);
}

function storageError(): never {
  throw new WtError(1, "Finding storage is unreadable, corrupt or symlinked. Nothing was changed.");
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

function sourceRound(value: unknown): string {
  const round = checkedText(value, "source round", 40);
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(round)) invalid("source round");
  return round;
}

function checkedBranch(value: unknown): string {
  return branchName(checkedText(value, "source branch", 63));
}

function parseInput(value: unknown): FindingInput {
  const data = object(value, INPUT_KEYS, OPTIONAL_KEYS);
  const source = object(data.source, ["kind", "branch", "round"]);
  if (source.kind !== "review") invalid("source kind");
  const result: Omit<FindingInput, "path" | "line"> = {
    title: checkedText(data.title, "title", 120),
    detail: checkedText(data.detail, "detail", 4000, true),
    kind: choice(data.kind, KINDS, "kind"),
    severity: choice(data.severity, ["high", "medium", "low"], "severity"),
    size: choice(data.size, ["small", "large"], "size"),
    source: { kind: source.kind, branch: checkedBranch(source.branch), round: sourceRound(source.round) },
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
    [...OPTIONAL_KEYS, "anchor", "approval", "claim", "resolution", "sightings", "postponedAt"],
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
  if (Object.hasOwn(data, "postponedAt")) timestamp(data.postponedAt);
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
  if (state !== "open" && state !== "claimed") {
    const resolution = object(data.resolution, RESOLUTION_KEYS[state]);
    timestamp(resolution.at);
    if (state === "fixed") commitSha(resolution.commit as string);
    if (state === "filed") {
      const { issue } = resolution;
      if (typeof issue !== "number" || !Number.isSafeInteger(issue) || issue < 1) invalid("issue number");
    }
    if (state === "dismissed") checkedText(resolution.reason, "dismissal reason", 200);
  } else if (Object.hasOwn(data, "resolution")) invalid("resolution");
  return data as unknown as Finding;
}

export function findingsDir(repo: Repo): string {
  return join(stateDir(repo), "findings");
}

/** lstat each component before descending; reads never create a directory. */
function storageDirectory(repo: Repo, create = false): boolean {
  try {
    if (!lstatSync(repo.commonDir).isDirectory()) storageError();
    for (const path of [stateDir(repo), findingsDir(repo)]) {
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
      if (!entry.isDirectory()) storageError();
      if (create) chmodSync(path, 0o700);
    }
    return true;
  } catch {
    return storageError();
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

function requireOpenFinding(finding: Finding): void {
  if (finding.state !== "open")
    throw new WtError(1, `Finding ${finding.id} is claimed or resolved. Nothing was changed.`);
}

function readOpenFinding(repo: Repo, id: string): Finding {
  const finding = readFinding(repo, id);
  requireOpenFinding(finding);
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

function mutate<T>(repo: Repo, fn: () => T): T {
  // Check the storage folder before even writing a lock in its parent.
  storageDirectory(repo);
  try {
    return withStateLock(repo, fn);
  } catch (e) {
    if (e instanceof WtError) throw e;
    return storageError();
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
        sameRun(finding.source.branch, finding.createdAt) ||
        finding.sightings?.some((sighting) => sameRun(sighting.branch, sighting.at))
      )
        return { added: false, seen: seenCount(finding) };
    }
    const at = new Date().toISOString();
    delete finding.postponedAt;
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

export function listFindings(
  repo: Repo,
  filters: FindingFilters = {},
  onSkipped?: (message: string) => void,
): ListedFinding[] {
  if (filters.state !== undefined) choice(filters.state, STATES, "state");
  if (filters.kind !== undefined) choice(filters.kind, KINDS, "kind");
  if (filters.path !== undefined) inputPath(filters.path);
  if (!storageDirectory(repo)) return [];
  const findings = withStateLock(repo, () => readStoredFindings(repo, onSkipped));
  return findings
    .filter(
      (finding) =>
        (filters.state === undefined || finding.state === filters.state) &&
        (!filters.approved || (isCodeFinding(finding) && finding.approval !== undefined)) &&
        (filters.kind === undefined || finding.kind === filters.kind) &&
        (filters.path === undefined || finding.path === filters.path || finding.path?.startsWith(`${filters.path}/`)),
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map(listedFinding);
}

export function checkedFindingIds(ids: string[]): string[] {
  if (ids.length === 0) invalid("ids");
  return [...new Set(ids.map(findingId))];
}

function isFixable(finding: Finding): finding is FixableFinding {
  return isCodeFinding(finding) && finding.kind !== "security" && finding.size === "small";
}

const NOT_FIXABLE = "/e-fix does not take security or large findings, follow-ups or retro notes.";

export function approveFindings(repo: Repo, ids: string[], priority: unknown): void {
  if (repo.callerTop !== repo.mainRoot)
    throw new WtError(2, "Only the main checkout approves findings. Nothing was changed.");
  const validIds = checkedFindingIds(ids);
  if (validIds.length !== ids.length) invalid("ids: duplicates");
  const checkedPriority = choice(priority, PRIORITIES, "priority");
  mutate(repo, () => {
    const approval = { priority: checkedPriority, at: new Date().toISOString() };
    const findings = validIds.map((id) => {
      const finding = readOpenFinding(repo, id);
      if (!isFixable(finding)) throw new WtError(2, `${NOT_FIXABLE} Nothing was changed.`);
      return { ...finding, approval };
    });
    writeFindings(repo, findings);
  });
}

export function postponeFindings(repo: Repo, ids: string[]): void {
  if (repo.callerTop !== repo.mainRoot)
    throw new WtError(2, "Only the main checkout postpones findings. Nothing was changed.");
  const validIds = checkedFindingIds(ids);
  mutate(repo, () => {
    const postponedAt = new Date().toISOString();
    const findings = validIds.map((id) => {
      const finding = readOpenFinding(repo, id);
      if (finding.kind === "security")
        throw new WtError(2, "Security findings cannot be postponed. Nothing was changed.");
      return { ...finding, postponedAt };
    });
    writeFindings(repo, findings);
  });
}

function requireFindingApproval(finding: Finding): void {
  if (!finding.approval)
    throw new WtError(
      2,
      `Finding ${finding.id} is not approved for fixing. The owner approves it with bin/findings approve. Nothing was changed.`,
    );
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

export function resolveFindings(
  repo: Repo,
  ids: string[],
  value: FindingResolution,
  owner?: ClaimOwner,
  ifOpen = false,
): void {
  const validIds = checkedFindingIds(ids);
  const resolution = object(value, [], Object.keys(RESOLUTION_KEYS));
  if (Object.keys(resolution).length !== 1) invalid("resolution");
  let state: keyof typeof RESOLUTION_KEYS;
  const detail: NonNullable<Finding["resolution"]> = { at: new Date().toISOString() };
  if (Object.hasOwn(resolution, "fixed")) {
    if (owner || repo.callerTop !== repo.mainRoot)
      throw new WtError(
        2,
        "A fixer's merge records its findings as fixed. A worktree cannot resolve a finding as fixed. Nothing was changed.",
      );
    state = "fixed";
    detail.commit = commitSha(resolution.fixed as string);
  } else if (Object.hasOwn(resolution, "filed")) {
    if (owner || repo.callerTop !== repo.mainRoot)
      throw new WtError(2, "Only the main checkout files findings as issues. Nothing was changed.");
    state = "filed";
    detail.issue = issueNumber(resolution.filed as string);
  } else if (Object.hasOwn(resolution, "dismissed")) {
    state = "dismissed";
    detail.reason = checkedText(resolution.dismissed, "dismissal reason", 200);
  } else {
    state = "stale";
    if (resolution.stale !== true) invalid("resolution");
  }
  const caller = owner ?? callerOwner(repo);
  mutate(repo, () => {
    const findings = validIds.map((id) => findingToSettle(repo, id, caller));
    if (state === "filed" && findings.some((finding) => finding.kind === "security"))
      throw new WtError(2, "Security findings never go into an issue. Nothing was changed.");
    if (ifOpen) {
      for (const finding of findings) {
        requireOpenFinding(finding);
        if (finding.approval) throw new WtError(1, `Finding ${finding.id} is approved. Nothing was changed.`);
      }
    } else if (findings.some((finding) => finding.state !== "open" && finding.state !== "claimed"))
      throw new WtError(1, "The finding is already resolved.");
    if (detail.commit) {
      const result = run("git", [...GIT_BASE, "cat-file", "-t", detail.commit], gitOptions(repo));
      gitResult(result.code, 2, "The fixed commit does not exist.");
      if (result.stdout.trim() !== "commit") invalid("fixed commit");
    }
    for (const finding of findings) {
      delete finding.claim;
      finding.state = state;
      finding.resolution = detail;
    }
    writeFindings(repo, findings);
  });
}
