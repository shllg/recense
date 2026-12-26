import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LIMITS } from "../packages/contract/src/limits.ts";
import type { PublishManifest } from "../packages/contract/src/manifest.ts";
import type { Target } from "../packages/contract/src/target.ts";
import type { Outcome } from "../packages/contract/src/thread.ts";
import type { RevisionView } from "../packages/contract/src/views.ts";
import type { WaitResult } from "../packages/contract/src/wait.ts";
import { publishedId } from "./perf/seed.ts";
import type { DemoRound } from "./screenshots/demo.ts";
import type { Reviewer } from "./ui-demo.ts";

const planPath = "docs/plan.md";
const pagePath = "docs/states.html";
const codePath = "src/retry.ts";
const attempts = "The client retries a failed upload forever.";
const wait = "Each retry waits two seconds";
const paused = "A paused upload keeps its place in the queue.";
const limit = "One user can run four uploads at once.";
const failed = "A failed upload shows a grey icon";
const stalled = "A stalled upload shows nothing at all.";
const signature = "export function nextDelay(attempt: number) {";
const fixedDelay = "  return 2000;";

function writeFiles(repo: string, revision: 1 | 2) {
  const first = revision === 1;
  const delay = `${wait}, counted from the moment the last attempt failed.`;
  writeFileSync(join(repo, planPath), [
    "# Retry plan", "## Attempts",
    first ? attempts : "Uploads stop after five attempts, then show an error.",
    "## Delay", `${delay} ${first ? "The wait has no jitter." : "After that, the wait doubles."}`,
    ...(first ? [paused] : []),
    "## Limits", limit,
  ].join("\n\n") + "\n");
  writeFileSync(join(repo, pagePath), `<!doctype html><html><head><title>Upload states</title></head><body>
<h1>Upload states</h1>
<p>${failed}${first ? "" : " and the word Failed"}.</p>
<p>A finished upload shows a check.</p>
<p>${first ? stalled : "Stalled uploads name the last error."}</p>
</body></html>
`);
  const backoff = "  const base = 2000;\n  return Math.min(base * 2 ** attempt, 60_000);";
  writeFileSync(join(repo, codePath), `${signature}\n${first ? fixedDelay : backoff}\n}\n`);
}

export async function seedAddressed(
  { sealed, sealedRoot, env, server }: Parameters<DemoRound>[0], reviewer: Reviewer,
): Promise<string> {
  const repo = join(sealedRoot, "uploads");
  mkdirSync(join(repo, "docs"), { recursive: true, mode: 0o700 });
  mkdirSync(join(repo, "src"), { mode: 0o700 });
  const git = (...args: string[]) => sealed.git(repo, env, ...args);
  function commit(message: string) {
    git("add", ".");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  }
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "# Uploads\n");
  const base = commit("start");
  const file = join(sealedRoot, "uploads.json");
  async function publish(revision: 1 | 2, ...args: string[]) {
    writeFiles(repo, revision);
    const manifest: PublishManifest = {
      version: 1, title: "Stop endless upload retries", base, head: commit(`revision ${revision}`), main: "writeup",
      topics: [{ slug: "retry", title: "Bounded retries", summary: "Uploads stop retrying.", importance: 1 }],
      files: [
        { path: codePath, role: "diff", topic: "retry" },
        { path: planPath, role: "doc", topic: "retry" },
        { path: pagePath, role: "doc", topic: "retry" },
        { path: planPath, role: "doc", topic: "retry", view: "source" },
      ],
      writeup: {
        overview: revision === 1 ? "The retry loop never ends today. This change bounds it."
          : "The retry loop used to run forever. This change stops it after five attempts.",
        tldr: "Uploads give up after a bounded number of attempts.", decisions: null,
        topics: { retry: { why: `Endless retries drain the battery${revision === 1 ? "" : " on phones"}.` } },
      },
    };
    writeFileSync(file, JSON.stringify(manifest), { mode: 0o600 });
    return publishedId(await server.cli(["publish", "--manifest", file, ...args], repo));
  }

  const reviewId = await publish(1);
  const review = `/api/v1/reviews/${reviewId}`;
  const view = await reviewer("GET", `${review}/revisions/1`) as RevisionView;
  const plan = view.docs.find((doc) => doc.path === planPath && doc.kind === "markdown");
  if (plan?.kind !== "markdown") throw new Error("Missing Markdown upload plan");
  const span = (quote: string): Target => {
    const block = plan.blocks.find((block) => block.text.includes(quote));
    if (!block) throw new Error(`Missing upload plan text: ${quote}`);
    const at = block.text.indexOf(quote);
    const end = at + quote.length;
    return {
      kind: "doc-span", path: planPath, blockId: block.id, quote,
      prefix: block.text.slice(Math.max(0, at - LIMITS.prefixSuffixChars), at),
      suffix: block.text.slice(end, end + LIMITS.prefixSuffixChars),
    };
  };
  const html = (quote: string): Target => ({ kind: "html-span", path: pagePath, quote, prefix: "", suffix: "" });
  const answers = new Map<string, { outcome: Outcome; reply: string }>();
  async function add(target: Target, body: string, outcome: Outcome, reply: string) {
    const { threadId } = await reviewer("POST", `${review}/threads`, { revision: 1, target, body });
    if (typeof threadId !== "string") throw new Error("Missing upload thread ID");
    answers.set(threadId, { outcome, reply });
  }
  await add(span(attempts), "Forever is too long. Stop at some point and tell the user.",
    "fixed", "Uploads now stop after five attempts and show an error.");
  await add(span(wait), "Please back off instead of a fixed wait.", "fixed", "The wait doubles after each attempt.");
  await add(span(paused), "Does this hold after a restart?", "explained", "No. The queue lives in memory, so I removed the claim.");
  await add(html(failed), "An icon alone is easy to miss.", "fixed", "The state now shows the word Failed too.");
  await add(html(stalled), "Say why it stalled.", "fixed", "A stalled upload names the last error.");
  await add({
    kind: "lines", side: "new", path: codePath, start: 2, end: 2, lines: [fixedDelay], before: [signature], after: ["}"],
  }, "This should grow with each attempt.", "fixed", "The delay doubles, up to a minute.");
  await add(span(limit), "Why four?", "explained", "Browsers allow six connections, and four leaves room for the page.");

  await reviewer("POST", `${review}/sends`, { revision: 1, kind: "go", mode: "fix-clear" });
  const save = join(sealedRoot, "uploads-wait");
  mkdirSync(save, { mode: 0o700 });
  const delivered: WaitResult = JSON.parse(await server.cli(["wait", reviewId, "--timeout", "60", "--save", save], repo));
  if (delivered.kind !== "go") throw new Error("Missing upload plan feedback");
  for (const comment of delivered.comments) {
    const answer = answers.get(comment.threadId);
    if (!answer) throw new Error("Unexpected upload plan comment");
    await server.cli(["reply", comment.id, "--status", answer.outcome, "--body", answer.reply], repo);
    answers.delete(comment.threadId);
  }
  if (answers.size) throw new Error("Missing upload plan comments");
  return publish(2, "--review", reviewId);
}
