// A worktree's long-running copy of the screenshot round. Only its start process replaces the
// served build. The port, CLI, database and signed-in browser sessions survive a web rebuild.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  cpSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync,
  rmSync, writeFileSync,
} from "node:fs";
import { get } from "node:http";
import { constants, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { Question, QuestionSet } from "../packages/contract/src/questions.ts";
import type { RevisionView } from "../packages/contract/src/views.ts";
import type { WaitResult } from "../packages/contract/src/wait.ts";
import { type DemoRound, playRound, startSealedDemo } from "./screenshots/demo.ts";
import { seedPdfReview } from "./screenshots/pdf-resources.ts";
import {
  assertSafePort, assertSealedPaths, canonicalPath, childEnvironment, currentProtectedStateDirs,
  sealedOrigin,
} from "./screenshots/safety.ts";
import { api, createSealedLifecycle } from "./screenshots/sealed.ts";
import { worktreePort } from "./ui-browser-mcp.ts";
import { seedAddressed } from "./ui-demo-addressed.ts";
import { seedContributors } from "./ui-demo-contributors.ts";
import { seedNeedsYou, seedNeedsYouAnswered, seedNeedsYouOptions } from "./ui-demo-needs-you.ts";
import { seedPicks } from "./ui-demo-picks.ts";
import { seedQuestionsPub, seedQuestionsReview } from "./ui-demo-questions.ts";
import { seedRecordings } from "./ui-demo-recordings.ts";
import { seedShots } from "./ui-demo-shots.ts";

const checkout = resolve(import.meta.dirname, "..");

interface DemoOwner {
  pid: number;
  started: string;
}

interface StartingDemo extends DemoOwner {
  phase: "starting";
  port: number;
  root?: string;
}

interface RunningDemo extends DemoOwner {
  phase: "running";
  port: number;
  origin: string;
  root: string;
  reviewId: string;
  build: number;
  result?: { request: string; error?: string };
}

type DemoState = StartingDemo | RunningDemo;

const stateFile = (top: string) => join(top, ".wt", "ui-demo.json");
const stopFile = (top: string) => `${stateFile(top)}.stop`;
const webDist = (top: string) => join(top, "apps", "web", "dist");

function isAlive(pid: number, group = false): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Invalid UI demo pid");
  try {
    process.kill(group ? -pid : pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    if ((error as NodeJS.ErrnoException).code === "EPERM") return true;
    throw error;
  }
}

function readState(top: string): DemoState {
  return JSON.parse(readFileSync(stateFile(top), "utf8"));
}

function existingState(top: string): DemoState | undefined {
  try {
    return readState(top);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function processInfo(args: string[]): string | undefined {
  const result = spawnSync("ps", args, {
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C", TZ: "UTC" }, encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status === 1 && !result.stderr.trim()) return;
  if (result.status !== 0)
    throw new Error(`Could not inspect the UI demo process: ${result.stderr}`);
  return result.stdout.trim() || undefined;
}

export function procStartTicks(stat: string): string {
  // Field 3 follows the closing parenthesis of the command name. Start time is field 22.
  const end = stat.lastIndexOf(")");
  const ticks = stat.slice(end + 1).trimStart().split(/\s+/)[19];
  if (end < 0 || !ticks || !/^\d+$/.test(ticks)) throw new Error("Invalid process stat start time");
  return ticks;
}

export function processStarted(pid: number): string | undefined {
  try {
    return `ticks:${procStartTicks(readFileSync(`/proc/${pid}/stat`, "utf8"))}`;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
  }
  const started = processInfo(["-o", "lstart=", "-p", String(pid)]);
  if (started) return `lstart:${started}`;
}

function liveOwner({ pid, started }: DemoOwner): boolean {
  return isAlive(pid) && typeof started === "string" && processStarted(pid) === started;
}

function ownedRecord(top: string, owner: DemoOwner): DemoState | undefined {
  const current = existingState(top);
  if (current && current.pid === owner.pid && current.started === owner.started) return current;
}

function removeRecord(top: string, owner: DemoOwner): void {
  if (ownedRecord(top, owner)) rmSync(stateFile(top), { force: true });
}

function writeAtomic(file: string, contents: string, publish = renameSync): void {
  const temp = `${file}.${randomUUID()}`;
  try {
    writeFileSync(temp, contents, { flag: "wx", mode: 0o600 });
    publish(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

function writeJson(file: string, value: object, publish = renameSync): void {
  writeAtomic(file, JSON.stringify(value), publish);
}

function demoFolder(root: string) {
  const tmpDir = realpathSync(tmpdir());
  if (root !== join(tmpDir, basename(root)) || !basename(root).startsWith("recense-ui-demo-"))
    throw new Error("Expected a private UI demo folder");
  const env = childEnvironment(root, process.platform);
  assertSealedPaths({
    root, tmpDir, recenseHome: env.RECENSE_HOME, realStateDirs: currentProtectedStateDirs(),
  }, canonicalPath);
  const info = lstatSync(root, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
    throw new Error("Expected a private UI demo folder");
  return env;
}

function runningDemo(top: string, port = worktreePort(top), state = readState(top)) {
  if (state.phase !== "running" || state.port !== port || state.origin !== sealedOrigin(port) ||
      !liveOwner(state))
    throw new Error("Expected a live demo on this worktree's port");
  const { root } = state;
  const env = demoFolder(root);
  if (!env) throw new Error("Expected a private UI demo folder");
  const server = JSON.parse(readFileSync(join(env.RECENSE_HOME, "server.json"), "utf8"));
  if (server.url !== state.origin || !Number.isSafeInteger(server.pid) || server.pid <= 0)
    throw new Error("The UI demo process no longer owns this server");
  const parentPid = execFileSync("ps", ["-o", "ppid=", "-p", String(server.pid)], {
    cwd: root, env, encoding: "utf8",
  });
  if (Number(parentPid) !== state.pid)
    throw new Error("The UI demo process no longer owns this server");
  return { state, env };
}

function copyWeb(source: string, destination: string): void {
  cpSync(source, destination, { recursive: true, filter: (path) => basename(path) !== ".vite" });
}

function servedIndex(origin: string): Promise<Buffer> {
  return new Promise((done, reject) => {
    const req = get(origin + "/", { agent: false, timeout: 2000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on("error", reject);
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        if (res.statusCode === 200) done(Buffer.concat(chunks));
        else reject(new Error("Index unavailable"));
      });
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("Index request timed out")));
  });
}

async function waitForIndex(origin: string, expected: Buffer): Promise<void> {
  const deadline = Date.now() + 10_000;
  do {
    const bytes = await servedIndex(origin).catch(() => undefined);
    if (bytes?.equals(expected)) return;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error("Timed out waiting for the demo to serve the rebuilt index.html");
}

async function stopOrphan(root: string, home: string, controllerPid: number, port: number) {
  let server;
  try {
    server = JSON.parse(readFileSync(join(home, "server.json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const { pid } = server;
  if (server.url !== sealedOrigin(port) || pid === controllerPid || !isAlive(pid)) return;
  const started = processStarted(pid);
  const matches = () => processInfo(["-ww", "-o", "args=", "-p", String(pid)])
    ?.includes(join(root, "app", "recense.mjs"));
  if (!started || !matches()) return;
  const owner = { pid, started };
  try {
    process.kill(pid, "SIGTERM");
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && liveOwner(owner)) await delay(100);
    if (liveOwner(owner) && matches()) {
      process.kill(pid, "SIGKILL");
      const killDeadline = Date.now() + 10_000;
      while (liveOwner(owner)) {
        if (Date.now() >= killDeadline)
          throw new Error(`Timed out waiting for UI demo server pid ${pid} to exit after SIGKILL`);
        await delay(100);
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

async function cleanStale(top: string, state: DemoState, port?: number): Promise<void> {
  if (state.root !== undefined) {
    const env = demoFolder(state.root);
    if (env) {
      const marker = join(state.root, "worktree");
      if (!lstatSync(marker, { throwIfNoEntry: false })?.isFile() ||
          readFileSync(marker, "utf8") !== realpathSync(top))
        throw new Error("The UI demo folder does not belong to this worktree");
      await stopOrphan(state.root, env.RECENSE_HOME, state.pid, port ?? worktreePort(top));
      rmSync(state.root, { recursive: true, force: true });
    }
  }
  removeRecord(top, state);
  console.log("Cleaned up a stale UI demo.");
}

export type Reviewer = (method: string, path: string, body?: unknown) => Promise<Record<string, unknown>>;

export async function seedAgentTags(
  context: Parameters<DemoRound>[0],
  reviewer: Reviewer,
): Promise<{ agentItem: string; sharedItem: string }> {
  const { sealed, sealedRoot, env, server } = context;
  const folder = join(sealedRoot, "agent-tags");
  mkdirSync(folder, { mode: 0o700 });
  sealed.git(folder, env, "init", "-q");
  writeFileSync(join(folder, "agent-tagged.md"), "# Draft guide\n\nThe guide needs a setup example.\n");
  writeFileSync(join(folder, "shared-tagged.md"), "# Review notes\n\nCheck the example in the next revision.\n");
  sealed.git(folder, env, "add", "agent-tagged.md", "shared-tagged.md");
  sealed.git(folder, env, "commit", "-qm", "add example documents");

  async function cliJson(args: string[]) {
    try {
      const out = await server.cli([...args, "--json"], folder);
      return JSON.parse(out.trim().split("\n").at(-1) as string);
    } catch {
      throw new Error(`The agent tag seed could not read the recense ${args[0]} result`);
    }
  }
  async function publish(doc: string, title: string, ...args: string[]): Promise<string> {
    const result = await cliJson(["publish", doc, "--title", title, ...args]);
    if (typeof result?.reviewId !== "string" || !result.reviewId)
      throw new Error(`Publishing ${doc} did not return a review ID`);
    return result.reviewId;
  }
  const agentItem = await publish("agent-tagged.md", "Tagged by an agent", "--tag", "needs-docs");
  const sharedItem = await publish("shared-tagged.md", "Tagged by you and an agent");
  const { id } = await reviewer("POST", "/api/v1/tags", { name: "follow-up" });
  if (typeof id !== "string" || !id) throw new Error("Creating follow-up did not return a tag ID");
  await reviewer("PATCH", `/api/v1/items/${sharedItem}/tags`, { add: [id], remove: [] });
  await cliJson(["tags", sharedItem, "--add", "follow-up"]);

  async function verifyItem(item: string, name: string, addedBy: string[]) {
    const result = await cliJson(["tags", item]);
    const tags = result?.tags;
    if (!Array.isArray(tags) || tags.length !== 1 || tags[0]?.name !== name ||
        !isDeepStrictEqual(tags[0].addedBy, addedBy))
      throw new Error(`Expected only ${name} added by ${addedBy.join(" and ")} on the seeded review`);
  }
  await verifyItem(agentItem, "needs-docs", ["agent"]);
  await verifyItem(sharedItem, "follow-up", ["reviewer", "agent"]);
  const { tags } = await reviewer("GET", "/api/v1/tags");
  for (const [name, creator] of [["needs-docs", "agent"], ["follow-up", "reviewer"]]) {
    if (!Array.isArray(tags) || !tags.some((tag) => tag?.name === name && tag.createdBy === creator))
      throw new Error(`Expected ${name} to be created by ${creator}`);
  }
  return { agentItem, sharedItem };
}

export const ISSUE_REPO_URL = "https://git.example.test/example/field-notes";
export const ISSUE_REMOTE = `${ISSUE_REPO_URL}.git`;
export const ISSUE_DOC_PATH = "release-checklist.md";
export const ISSUE_DOC = `# Release checklist

The download page waits for #41, which moves the installer links.

The fix in #38 made the first review load faster. Check it on a phone before the release.

The request in #35 was closed without a change, so the release notes keep the old date format.
`;
export const ISSUE_REFS = [
  { number: 41, title: "Move the installer links to the download page", state: "open" },
  { number: 38, title: "Load the first review before every doc is ready", state: "merged" },
  { number: 35, title: "Show the release date beside each version", state: "closed" },
];
export const ISSUE_COMMENT = "Does #41 need to land before this release?";

export async function seedIssueReview(
  { sealed, sealedRoot, env, server }: Parameters<DemoRound>[0], reviewer: Reviewer,
): Promise<string> {
  const folder = join(sealedRoot, "issue-cards");
  mkdirSync(folder, { mode: 0o700 });
  sealed.git(folder, env, "init", "-q");
  sealed.git(folder, env, "remote", "add", "origin", ISSUE_REMOTE);
  writeFileSync(join(folder, ISSUE_DOC_PATH), ISSUE_DOC);
  sealed.git(folder, env, "add", ISSUE_DOC_PATH);
  sealed.git(folder, env, "commit", "-qm", "add the release checklist");

  const manifestDir = join(sealedRoot, "issue-cards-manifest");
  mkdirSync(manifestDir, { mode: 0o700 });
  const manifest = join(manifestDir, "review.json");
  writeJson(manifest, {
    version: 1, title: "Release checklist", topics: [],
    files: [{ path: ISSUE_DOC_PATH, role: "doc" }],
    writeup: { overview: "", tldr: "", decisions: null, topics: {} },
    issueRefs: ISSUE_REFS,
  });
  const out = await server.cli(["publish", "--manifest", manifest, "--key", "release-checklist-demo"], folder);
  let reviewId: unknown;
  try {
    reviewId = JSON.parse(out.trim().split("\n").at(-1) as string)?.reviewId;
  } catch {
    throw new Error("Publishing the release checklist did not return JSON");
  }
  if (typeof reviewId !== "string" || !reviewId)
    throw new Error("Publishing the release checklist did not return a review ID");

  const review = `/api/v1/reviews/${reviewId}`;
  const view = await reviewer("GET", `${review}/revisions/1`) as RevisionView;
  if (view.repoUrl !== ISSUE_REPO_URL || !isDeepStrictEqual(view.issueRefs, ISSUE_REFS))
    throw new Error("The release checklist revision is missing its expected repository URL or issue references");
  const doc = view.docs.find((doc) => doc.path === ISSUE_DOC_PATH);
  const quote = "The download page waits for";
  const block = doc?.kind === "markdown" && doc.blocks.find((block) => block.text.startsWith(`${quote} #41`));
  if (!block) throw new Error(`The #41 paragraph is missing from ${ISSUE_DOC_PATH}`);
  await reviewer("POST", `${review}/threads`, {
    revision: 1,
    target: {
      kind: "doc-span", path: ISSUE_DOC_PATH, blockId: block.id, quote,
      prefix: "", suffix: block.text.slice(quote.length, quote.length + 32),
    },
    body: ISSUE_COMMENT,
  });
  return reviewId;
}

function exportQuestionSet(revision: 1 | 2): QuestionSet {
  const context = [
    "The sample issue list changes throughout the week. At each handover, the owner copies the open rows into a file so the next reviewer can see what still needs attention.",
    "A **manual export** would capture the list as it looks at the time of download. The reviewer could keep that copy beside the next one and compare the two.",
    "Last week a sample issue changed branches between handovers. Its title stayed the same, so the two copies looked identical until someone checked the branch in the list.",
    "The first export could include the branch alongside the title. Keeping those fields in separate columns would let the reviewer sort by branch without editing the titles.",
    "A reviewer sometimes needs just the open issues from one branch. Applying the current filters to the download would give them the rows they already chose on screen.",
    "Taking this issue next would leave time to try one handover with the exported file. The owner could then decide which columns to keep before the next batch of sample issues arrives.",
  ];
  const questions: Question[] = [
    {
      id: "export-next", type: "yes-no", prompt: "Take the sample export issue next?",
      context: context.slice(0, revision === 1 ? 2 : context.length).join("\n\n"),
    },
    {
      id: "export-format", type: "one", prompt: "Which format should the export use?",
      options: [
        { id: "csv", label: "CSV", recommended: true }, { id: "json", label: "JSON" },
        { id: "tsv", label: "Tab-separated text" },
      ],
    },
    {
      id: "export-columns", type: "many", prompt: "Which columns belong in the export?",
      options: [
        { id: "title", label: "Title" }, { id: "branch", label: "Branch" },
        { id: "state", label: "State" }, { id: "updated", label: "Last update" },
      ],
    },
    { id: "export-name", type: "text", prompt: "What should the export file be called?" },
  ];
  if (revision === 1)
    questions.push({ id: "export-nightly", type: "yes-no", prompt: "Run the export every night?" });
  questions.push({
    id: "export-limit", type: "one",
    prompt: revision === 1 ? "How many rows may one export hold?" : "How many rows may one export file hold?",
    options: [{ id: "small", label: "1,000" }, { id: "large", label: "10,000" }],
  });
  if (revision === 2)
    questions.push({ id: "export-notify", type: "yes-no", prompt: "Tell the owner when an export is ready?" });
  return { version: 1, intro: "Choose how the sample issue list should export its rows.", questions };
}

export async function seedAskReview(
  { sealed, sealedRoot, env, server }: Parameters<DemoRound>[0], reviewer: Reviewer,
): Promise<string> {
  const folder = join(sealedRoot, "ask-demo");
  mkdirSync(folder, { mode: 0o700 });
  sealed.git(folder, env, "init", "-q");
  const path = "questions.json";
  const publish = ["publish", "--questions", path, "--title", "Sample export questions", "--key", "ask-demo", "--json"];
  writeJson(join(folder, path), exportQuestionSet(1));
  const { reviewId } = JSON.parse(await server.cli(publish, folder));
  if (typeof reviewId !== "string" || !reviewId)
    throw new Error("Publishing the sample export questions did not return a review ID");

  const review = `/api/v1/reviews/${reviewId}`;
  const answers = [
    { questionId: "export-nightly", choice: "no", body: "", reply: "Noted; the export stays manual for now." },
    {
      questionId: "export-limit", choice: "small", body: "Start small; we can raise it later.",
      reply: "Set the first limit to 1,000 rows.",
    },
  ];
  for (const { questionId, choice, body } of answers)
    await reviewer("POST", `${review}/threads`, {
      revision: 1, target: { kind: "question", path, questionId }, answer: { choices: [choice] }, body,
    });
  await reviewer("POST", `${review}/sends`, { revision: 1, kind: "go" });
  const save = join(sealedRoot, "ask-wait");
  mkdirSync(save, { mode: 0o700 });
  const feedback = await server.cli(["wait", reviewId, "--timeout", "60", "--save", save], folder);
  const delivered: WaitResult = JSON.parse(feedback);
  if (delivered.kind !== "go") throw new Error("The agent did not receive the sample export answers");
  for (const { questionId, reply } of answers) {
    const comment = delivered.comments.find((entry) => entry.answer?.questionId === questionId);
    if (!comment) throw new Error(`The sample export Send is missing the answer to ${questionId}`);
    await server.cli(["reply", comment.id, "--status", "explained", "--body", reply], folder);
  }

  writeJson(join(folder, path), exportQuestionSet(2));
  await server.cli([...publish, "--review", reviewId], folder);
  const view = await reviewer("GET", `${review}/revisions/2`) as RevisionView;
  const expected = ["export-next", "export-format", "export-columns", "export-name", "export-limit", "export-notify"];
  if (!isDeepStrictEqual(view.questionSet?.questions.map((question) => question.id), expected))
    throw new Error("Revision 2 of the sample export Ask is missing its six questions in display order");
  const threadFor = (id: string) =>
    view.threads.find(({ target }) => target.kind === "question" && target.questionId === id);
  if (!threadFor("export-limit")?.questionChanged)
    throw new Error("The export-limit thread is missing its question change");
  const nightly = threadFor("export-nightly");
  if (!nightly?.comments.some((comment) => comment.author === "user" && comment.sent && comment.answer) ||
      !nightly.comments.some((comment) => comment.author === "agent"))
    throw new Error("The dropped export-nightly question is missing its sent answer or agent reply");
  return reviewId;
}

function makeReviewer(result: Awaited<ReturnType<typeof playRound>>): Reviewer {
  return (method, path, body) => api(result.desktop, method, path, body);
}

type UiRoundResult = Awaited<ReturnType<DemoRound>> & {
  askReviewId?: string;
  questionsPubId?: string;
  questionsReviewId?: string;
  recordings?: Awaited<ReturnType<typeof seedRecordings>>;
  shots?: Awaited<ReturnType<typeof seedShots>>;
  addressedReviewId?: string;
  contributorsReviewId?: string;
  needsYouReviewId?: string;
  needsYouAnsweredReviewId?: string;
  needsYouOptionsReviewId?: string;
};
type UiRound = (context: Parameters<DemoRound>[0]) => Promise<UiRoundResult>;

export function startRound(
  agentTags: boolean, pdfs = false, asks = false, recordings = false, shots = false, addressed = false,
  contributors = false, picks = false, needsYou = false,
  steps = {
    playRound, makeReviewer, seedAgentTags, seedIssueReview, seedAskReview, seedQuestionsPub, seedQuestionsReview,
    seedPdfReview, seedRecordings, seedShots, seedAddressed, seedContributors, seedPicks,
    seedNeedsYou, seedNeedsYouAnswered, seedNeedsYouOptions,
  },
): UiRound {
  return async (context) => {
    const result = await steps.playRound(context);
    const reviewer = steps.makeReviewer(result);
    const tags = agentTags ? await steps.seedAgentTags(context, reviewer) : undefined;
    const issueReviewId = await steps.seedIssueReview(context, reviewer);
    const askReviewId = asks ? await steps.seedAskReview(context, reviewer) : undefined;
    const questionsPubId = asks ? await steps.seedQuestionsPub(context, reviewer) : undefined;
    const questionsReviewId = asks ? await steps.seedQuestionsReview(context, reviewer) : undefined;
    if (picks && askReviewId) await steps.seedPicks(context, reviewer, askReviewId);
    const pdfReviewId = pdfs ? await steps.seedPdfReview(context) : undefined;
    const recordingReviews = recordings ? await steps.seedRecordings(context) : undefined;
    const shotReviews = shots ? await steps.seedShots(context) : undefined;
    const addressedReviewId = addressed ? await steps.seedAddressed(context, reviewer) : undefined;
    const contributorsReviewId = contributors ? await steps.seedContributors(context, reviewer) : undefined;
    const needsYouReviewId = needsYou ? await steps.seedNeedsYou(context, reviewer) : undefined;
    const needsYouAnsweredReviewId = needsYou ? await steps.seedNeedsYouAnswered(context, reviewer) : undefined;
    const needsYouOptionsReviewId = needsYou ? await steps.seedNeedsYouOptions(context, reviewer) : undefined;
    return {
      ...result, agentTags: tags, issueReviewId, askReviewId, questionsPubId, questionsReviewId, pdfReviewId,
      recordings: recordingReviews, shots: shotReviews, addressedReviewId, contributorsReviewId,
      needsYouReviewId, needsYouAnsweredReviewId, needsYouOptionsReviewId,
    };
  };
}

export async function startDemo(top: string, round?: UiRound, port = worktreePort(top)) {
  assertSafePort(port);
  const previousState = existingState(top);
  if (previousState) {
    if (liveOwner(previousState)) throw new Error("This worktree already has a live UI demo");
    await cleanStale(top, previousState, port);
  }
  const cliDist = join(top, "apps", "recense", "dist");
  if (!existsSync(join(cliDist, "recense.mjs")) || !existsSync(join(webDist(top), "index.html")))
    throw new Error("Run pnpm build first.");

  const started = processStarted(process.pid);
  if (!started) throw new Error("Could not identify the UI demo controller");
  const starting: StartingDemo = { phase: "starting", pid: process.pid, started, port };
  function forgetState() {
    clearInterval(poll);
    process.off("exit", forgetState);
    removeRecord(top, starting);
  }
  try {
    writeJson(stateFile(top), starting, linkSync);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error("This worktree already has a live UI demo");
    throw error;
  }
  const requestFile = stopFile(top);
  let running = false;
  const poll = setInterval(() => {
    if (lstatSync(requestFile, { throwIfNoEntry: false })) {
      rmSync(requestFile, { force: true });
      process.kill(process.pid, "SIGINT");
    } else if (running) pollRebuild();
  }, 200).unref();
  process.once("exit", forgetState);

  const demo: Awaited<ReturnType<typeof startSealedDemo>> & UiRoundResult = await startSealedDemo({
    keep: false, port, out: join(top, ".wt", "ui"),
    entry(root) {
      writeFileSync(join(root, "worktree"), realpathSync(top), { flag: "wx", mode: 0o600 });
      writeJson(stateFile(top), { ...starting, root });
      const app = join(root, "app");
      cpSync(cliDist, app, { recursive: true, filter: (path) => path !== join(cliDist, "web") });
      copyWeb(webDist(top), join(app, "web"));
      return join(app, "recense.mjs");
    },
  }, round).catch((error) => {
    forgetState();
    throw error;
  });
  const { root, origin, reviewId } = demo;
  const { recordings, shots }: UiRoundResult = demo;
  const state: RunningDemo = { ...starting, phase: "running", root, origin, reviewId, build: 0 };

  // The requester holds rebuild/ until it receives its result. Take ownership of the complete
  // build before the first await, so even a requester timeout cannot remove files being installed.
  const staging = join(root, "rebuild");
  const ready = join(staging, "ready");
  const incoming = join(root, "incoming-web");
  const previous = join(root, "previous-web");
  const web = join(root, "app", "web");
  async function install() {
    const request = readFileSync(ready, "utf8");
    rmSync(ready);
    try {
      renameSync(join(staging, "web"), incoming);
      const expected = readFileSync(join(incoming, "index.html"));
      // The server caches pub-frame.css. Stop it before exchanging the web directories.
      const cli = await demo.restart(() => {
        renameSync(web, previous);
        renameSync(incoming, web);
      });
      await waitForIndex(origin, expected);
      const reviews = JSON.parse(await cli(["ls", "--json"], root, 10_000));
      if (!reviews.items.some((item: { id: string }) => item.id === reviewId))
        throw new Error("The demo review is missing after restart");
      rmSync(previous, { recursive: true });
      state.build++;
      state.result = { request };
    } catch (error) {
      if (existsSync(previous)) {
        await demo.restart(() => {
          rmSync(web, { force: true, recursive: true });
          renameSync(previous, web);
        });
      }
      rmSync(incoming, { force: true, recursive: true });
      state.result = { request, error: error instanceof Error ? error.message : String(error) };
    }
    writeJson(stateFile(top), state);
  }

  let installing: Promise<void> | undefined;
  function pollRebuild() {
    if (installing || !existsSync(ready)) return;
    installing = install().catch(async (error) => {
      console.error("Could not recover the UI demo:", error.message);
      await stop();
      process.exitCode = 1;
    }).finally(() => { installing = undefined; });
  }
  async function stop() {
    running = false;
    await demo.stop();
    forgetState();
  }
  try {
    if (demo.browser) {
      demo.browser.check();
      await demo.browser.close();
    }
    writeJson(stateFile(top), state);
    running = true;
    return {
      root, origin, reviewId, stop,
      ...(demo.agentTags && { agentTags: demo.agentTags }),
      ...(demo.issueReviewId && { issueReviewId: demo.issueReviewId }),
      ...(demo.askReviewId && { askReviewId: demo.askReviewId }),
      ...(demo.questionsPubId && { questionsPubId: demo.questionsPubId }),
      ...(demo.questionsReviewId && { questionsReviewId: demo.questionsReviewId }),
      ...(demo.pdfReviewId && { pdfReviewId: demo.pdfReviewId }),
      ...(recordings && { recordings }),
      ...(shots && { shots }),
      ...(demo.addressedReviewId && { addressedReviewId: demo.addressedReviewId }),
      ...(demo.contributorsReviewId && { contributorsReviewId: demo.contributorsReviewId }),
      ...(demo.needsYouReviewId && { needsYouReviewId: demo.needsYouReviewId }),
      ...(demo.needsYouAnsweredReviewId && { needsYouAnsweredReviewId: demo.needsYouAnsweredReviewId }),
      ...(demo.needsYouOptionsReviewId && { needsYouOptionsReviewId: demo.needsYouOptionsReviewId }),
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

export async function stop(top: string, port?: number, timeout?: number): Promise<void> {
  const state = existingState(top);
  if (!state) {
    console.log("No UI demo runs in this worktree.");
    return;
  }
  if (!liveOwner(state)) {
    await cleanStale(top, state, port);
    return;
  }
  if (state.phase !== "starting") runningDemo(top, port, state);
  const file = stopFile(top);
  const request = randomUUID();
  writeAtomic(file, request);
  try {
    const deadline = Date.now() + (timeout ?? (state.phase === "starting" ? 30_000 : 15_000));
    while (liveOwner(state)) {
      if (Date.now() >= deadline)
        throw new Error("Timed out waiting for the UI demo to exit and remove its state file");
      await delay(100);
    }
    const remaining = ownedRecord(top, state);
    if (remaining) await cleanStale(top, remaining, port);
  } finally {
    try {
      const info = lstatSync(file, { throwIfNoEntry: false });
      if (info?.isFile() && info.size === request.length && readFileSync(file, "utf8") === request)
        rmSync(file, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

export function buildWeb(
  top: string, signal: AbortSignal, timeout = 5 * 60_000, staging?: string,
): Promise<void> {
  return new Promise((done, reject) => {
    // EOF before publication means the requester died. Only start pnpm after recording the group.
    // Descriptor 3 preserves the checkout build's original stdin.
    const child = spawn("sh", ["-c", "read -r ready && exec pnpm --dir apps/web build <&3 3<&-"], {
      cwd: top, env: process.env, stdio: ["pipe", "inherit", "inherit", 0], detached: true,
    });
    const killBuild = () => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    };
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killBuild();
    }, timeout);
    signal.addEventListener("abort", killBuild, { once: true });
    if (signal.aborted) killBuild();
    child.once("error", reject);
    child.once("close", (code, cause) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", killBuild);
      if (timedOut) reject(new Error(`Web build timed out after ${timeout} ms`));
      else if (code !== 0) reject(new Error(`Web build exited with ${cause ?? code}`));
      else done();
    });
    const gate = child.stdin!;
    gate.once("error", reject);
    try {
      if (staging && child.pid)
        writeJson(join(staging, "owner"), { pid: process.pid, group: child.pid });
      gate.end("ready\n");
    } catch (error) {
      gate.destroy();
      reject(error);
    }
  });
}

function lockOwner(staging: string) {
  let record;
  try {
    record = JSON.parse(readFileSync(join(staging, "owner"), "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const valid = (id: number) => Number.isSafeInteger(id) && id > 0 && id <= 0x7fffffff;
  // Older demos recorded just the requester's pid.
  const pid = typeof record === "number" ? record : record?.pid;
  return {
    pid: valid(pid) ? pid : undefined,
    group: valid(record?.group) ? record.group : undefined,
  };
}

function takeRebuildLock(staging: string) {
  const candidate = `${staging}.${randomUUID()}`;
  mkdirSync(candidate, { mode: 0o700 });
  try {
    writeJson(join(candidate, "owner"), { pid: process.pid });
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(candidate, staging);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
        const info = lstatSync(staging, { throwIfNoEntry: false, bigint: true });
        const owner = lockOwner(staging);
        if (owner?.pid && isAlive(owner.pid))
          throw new Error(`Another rebuild is running (pid ${owner.pid})`);
        // The requester could have published its group just before it died.
        const group = owner?.group ?? lockOwner(staging)?.group;
        if (group && isAlive(group, true)) {
          const name = `A previous rebuild's web build (process group ${group})`;
          throw new Error(`${name} is still running`);
        }
        if (attempt) throw new Error("Could not acquire the rebuild lock after retrying");
        if (!info || lstatSync(staging, { throwIfNoEntry: false, bigint: true })?.ino !== info.ino)
          continue;
        // Both contenders for this stale inode use the same destination. Keep it nonempty
        // until demo cleanup so a late contender cannot move the next writer's lock.
        try {
          renameSync(staging, `${staging}.stale.${info.ino}`);
        } catch (moveError) {
          const code = (moveError as NodeJS.ErrnoException).code;
          if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") throw moveError;
        }
      }
    }
  } finally {
    rmSync(candidate, { recursive: true, force: true });
  }
  return () => {
    // Unpublish the whole lock before deleting its owner and build files.
    if (existsSync(staging)) renameSync(staging, candidate);
    rmSync(candidate, { recursive: true, force: true });
  };
}

export async function rebuild(
  top: string,
  build?: (top: string, signal: AbortSignal) => void | Promise<void>,
  port = worktreePort(top),
): Promise<string> {
  const { state } = runningDemo(top, port);
  const staging = join(state.root, "rebuild");
  const release = takeRebuildLock(staging);
  const controller = new AbortController();
  const interrupt = (signal: NodeJS.Signals) => {
    try {
      controller.abort();
      release();
    } finally {
      process.exit(128 + constants.signals[signal]);
    }
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const signal of signals) process.on(signal, interrupt);
  try {
    if (build) await build(top, controller.signal);
    else await buildWeb(top, controller.signal, undefined, staging);
    copyWeb(webDist(top), join(staging, "web"));
    const current = runningDemo(top, port).state;
    if (current.root !== state.root || current.pid !== state.pid)
      throw new Error("The UI demo changed during the build");
    const request = randomUUID();
    // Publish the request only after its ID is fully written for the controller's next poll.
    const pending = join(staging, "request");
    writeFileSync(pending, request, { mode: 0o600 });
    renameSync(pending, join(staging, "ready"));
    const deadline = Date.now() + 45_000;
    do {
      await delay(100);
      const ack = readState(top);
      if (ack.phase !== "running" || ack.root !== state.root || !liveOwner(state))
        throw new Error("The UI demo stopped during rebuild");
      if (ack.result?.request === request) {
        if (ack.result.error !== undefined) throw new Error(ack.result.error);
        if (ack.reviewId !== state.reviewId) throw new Error("Unexpected demo rebuild result");
        return state.origin;
      }
    } while (Date.now() < deadline);
    throw new Error(
      "Timed out waiting for the UI demo to restart and verify the rebuilt index.html",
    );
  } finally {
    for (const signal of signals) process.off(signal, interrupt);
    release();
  }
}

async function pair(top: string): Promise<string> {
  const { state, env } = runningDemo(top);
  const sealed = createSealedLifecycle("ui-demo pair");
  try {
    const entry = join(state.root, "app", "recense.mjs");
    return await sealed.pairingLink(entry, state.root, env, state.origin);
  } finally {
    await sealed.cleanup();
  }
}

class UsageError extends Error {}

export function demoCommand(args: string[]) {
  const [command, ...flags] = args;
  const options = new Set(flags);
  if (command === "start" && options.size === flags.length &&
      flags.every((flag) =>
        flag === "--agent-tags" || flag === "--pdfs" || flag === "--asks" || flag === "--recordings" ||
        flag === "--shots" || flag === "--addressed" || flag === "--contributors" || flag === "--picks" ||
        flag === "--needs-you"))
    return {
      command, agentTags: options.has("--agent-tags"), pdfs: options.has("--pdfs"),
      asks: options.has("--asks") || options.has("--picks"), picks: options.has("--picks"),
      recordings: options.has("--recordings"), shots: options.has("--shots"),
      addressed: options.has("--addressed"), contributors: options.has("--contributors"),
      needsYou: options.has("--needs-you"),
    };
  if (args.length === 1 && (command === "rebuild" || command === "pair" || command === "stop"))
    return {
      command, agentTags: false, pdfs: false, asks: false, recordings: false, shots: false,
      addressed: false, contributors: false, picks: false, needsYou: false,
    };
  throw new UsageError(
    "Usage: node scripts/ui-demo.ts <start [--agent-tags] [--pdfs] [--asks] [--recordings] [--shots] [--addressed] [--contributors] [--picks] [--needs-you] | rebuild | pair | stop>",
  );
}

export function startLines(demo: UiRoundResult & { origin: string }): string[] {
  const lines = [`origin: ${demo.origin}`, `review: ${demo.origin}/r/${demo.reviewId}`];
  if (demo.issueReviewId) lines.push(`issue cards: ${demo.origin}/r/${demo.issueReviewId}`);
  if (demo.askReviewId) lines.push(`ask: ${demo.origin}/r/${demo.askReviewId}`);
  if (demo.questionsPubId) lines.push(`questions pub: ${demo.origin}/r/${demo.questionsPubId}`);
  if (demo.questionsReviewId) lines.push(`questions review: ${demo.origin}/r/${demo.questionsReviewId}`);
  if (demo.agentTags) {
    lines.push(`agent tag: ${demo.origin}/r/${demo.agentTags.agentItem}`);
    lines.push(`shared tag: ${demo.origin}/r/${demo.agentTags.sharedItem}`);
  }
  if (demo.pdfReviewId) lines.push(`pdf review: ${demo.origin}/r/${demo.pdfReviewId}`);
  if (demo.recordings) {
    lines.push(`recording writeup: ${demo.origin}/r/${demo.recordings.writeupReviewId}?tab=writeup`);
    lines.push(`recording doc: ${demo.origin}/r/${demo.recordings.docReviewId}?tab=docs&doc=doc.md`);
  }
  if (demo.shots) {
    lines.push(`shots writeup: ${demo.origin}/r/${demo.shots.writeupReviewId}?tab=writeup`);
    lines.push(`shots doc: ${demo.origin}/r/${demo.shots.docReviewId}?tab=docs&doc=doc.md`);
  }
  if (demo.addressedReviewId)
    lines.push(`addressed: ${demo.origin}/r/${demo.addressedReviewId}?rev=2&tab=comments`);
  if (demo.contributorsReviewId)
    lines.push(`contributors: ${demo.origin}/r/${demo.contributorsReviewId}?tab=comments`);
  if (demo.needsYouReviewId)
    lines.push(`needs you: ${demo.origin}/r/${demo.needsYouReviewId}?tab=writeup`);
  if (demo.needsYouAnsweredReviewId)
    lines.push(`needs you answered: ${demo.origin}/r/${demo.needsYouAnsweredReviewId}?rev=2&tab=writeup`);
  if (demo.needsYouOptionsReviewId)
    lines.push(`needs you options: ${demo.origin}/r/${demo.needsYouOptionsReviewId}?tab=writeup`);
  return lines;
}

if (import.meta.main) {
  try {
    const { command, agentTags, pdfs, asks, recordings, shots, addressed, contributors, picks, needsYou } =
      demoCommand(process.argv.slice(2));
    if (command === "start") {
      const round = startRound(agentTags, pdfs, asks, recordings, shots, addressed, contributors, picks, needsYou);
      const demo = await startDemo(checkout, round);
      console.log(startLines(demo).join("\n"));
    } else if (command === "rebuild") console.log(await rebuild(checkout));
    else if (command === "stop") await stop(checkout);
    else console.log(await pair(checkout));
  } catch (error) {
    console.error(error instanceof UsageError ? error.message :
      `ui-demo: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
