import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, fork, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync,
  writeFileSync, writeSync,
} from "node:fs";
import { type IncomingMessage, request } from "node:http";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pdfInfo } from "../apps/recense/src/server/publish/pdf-info.ts";
import { PublishManifest } from "../packages/contract/src/manifest.ts";
import { NEEDS_YOU_PATH } from "../packages/contract/src/needs-you.ts";
import { parseQuestionSet, Question } from "../packages/contract/src/questions.ts";
import { ContributionBatch } from "../packages/contract/src/second-opinion.ts";
import { AddCommentRequest, CreateThreadRequest } from "../packages/contract/src/thread.ts";
import type { RevisionView } from "../packages/contract/src/views.ts";
import type { DemoRound, playRound } from "./screenshots/demo.ts";
import { writePdfReview } from "./screenshots/pdf-resources.ts";
import { childEnvironment, sealedOrigin } from "./screenshots/safety.ts";
import {
  buildWeb, demoCommand, processStarted, procStartTicks, rebuild, seedAskReview, startDemo, startLines, startRound, stop,
} from "./ui-demo.ts";
import { seedAddressed } from "./ui-demo-addressed.ts";
import { seedContributors } from "./ui-demo-contributors.ts";
import { seedNeedsYou, seedNeedsYouAnswered, seedNeedsYouOptions } from "./ui-demo-needs-you.ts";
import { seedPicks } from "./ui-demo-picks.ts";
import { seedQuestionsPub, seedQuestionsReview } from "./ui-demo-questions.ts";
import { seedShots } from "./ui-demo-shots.ts";

const recense = join(import.meta.dirname, "..", "apps", "recense");
const { build } = createRequire(join(recense, "package.json"))("esbuild");

test("only start accepts the optional demo seeds, separately or together", () => {
  for (const command of ["start", "rebuild", "pair", "stop"])
    assert.deepEqual(demoCommand([command]), {
      command, agentTags: false, pdfs: false, asks: false, recordings: false, shots: false,
      addressed: false, contributors: false, picks: false, needsYou: false,
    });
  for (const flags of [
    ["--agent-tags"], ["--pdfs"], ["--asks"], ["--recordings"], ["--shots"],
    ["--addressed"], ["--addressed", "--shots"],
    ["--contributors"], ["--contributors", "--addressed"],
    ["--picks"], ["--picks", "--asks"], ["--picks", "--contributors"],
    ["--needs-you"], ["--needs-you", "--contributors"], ["--picks", "--needs-you"],
    ["--pdfs", "--agent-tags"], ["--agent-tags", "--pdfs"], ["--asks", "--agent-tags"],
    ["--pdfs", "--asks"], ["--recordings", "--pdfs"], ["--agent-tags", "--recordings"], ["--recordings", "--asks"],
    ["--shots", "--recordings"], ["--asks", "--shots"],
    ["--asks", "--agent-tags", "--pdfs"], ["--pdfs", "--recordings", "--agent-tags"],
    ["--agent-tags", "--pdfs", "--recordings"], ["--agent-tags", "--recordings", "--asks"],
    ["--recordings", "--asks", "--pdfs"], ["--agent-tags", "--pdfs", "--asks", "--recordings"],
    ["--recordings", "--asks", "--pdfs", "--agent-tags"],
    ["--shots", "--agent-tags", "--pdfs", "--asks", "--recordings"],
    ["--shots", "--agent-tags", "--pdfs", "--asks", "--recordings", "--addressed"],
    ["--shots", "--agent-tags", "--pdfs", "--asks", "--recordings", "--addressed", "--contributors"],
    ["--shots", "--agent-tags", "--pdfs", "--asks", "--recordings", "--addressed", "--contributors", "--picks", "--needs-you"],
  ])
    assert.deepEqual(demoCommand(["start", ...flags]), {
      command: "start", agentTags: flags.includes("--agent-tags"), pdfs: flags.includes("--pdfs"),
      asks: flags.includes("--asks") || flags.includes("--picks"), picks: flags.includes("--picks"),
      recordings: flags.includes("--recordings"), shots: flags.includes("--shots"),
      addressed: flags.includes("--addressed"), contributors: flags.includes("--contributors"),
      needsYou: flags.includes("--needs-you"),
    });
  for (const args of [
    [], ["other"], ["start", "--agent-tags", "--agent-tags"], ["start", "--other"],
    ["rebuild", "--agent-tags"], ["pair", "x"], ["stop", "--agent-tags"],
    ["start", "--pdfs", "--pdfs"], ["start", "--pdfs", "--other"], ["rebuild", "--pdfs"], ["pair", "--pdfs"], ["stop", "--pdfs"],
    ["start", "--asks", "--asks"], ["start", "--asks", "--other"], ["rebuild", "--asks"], ["pair", "--asks"], ["stop", "--asks"],
    ["start", "--recordings", "--recordings"], ["start", "--recordings", "--other"],
    ["start", "--shots", "--shots"], ["start", "--shots", "--other"],
    ["rebuild", "--shots"], ["pair", "--shots"], ["stop", "--shots"],
    ["start", "--addressed", "--addressed"], ["start", "--addressed", "--other"],
    ["rebuild", "--addressed"], ["pair", "--addressed"], ["stop", "--addressed"],
    ["start", "--picks", "--picks"], ["rebuild", "--picks"], ["pair", "--picks"], ["stop", "--picks"],
    ["start", "--contributors", "--contributors"], ["start", "--contributors", "--other"],
    ["rebuild", "--contributors"], ["pair", "--contributors"], ["stop", "--contributors"],
    ["start", "--needs-you", "--needs-you"], ["start", "--needs-you", "--other"],
    ["rebuild", "--needs-you"], ["pair", "--needs-you"], ["stop", "--needs-you"],
    ["rebuild", "--recordings"], ["pair", "--recordings"], ["stop", "--recordings"],
  ]) {
    assert.throws(() => demoCommand(args), {
      message:
        "Usage: node scripts/ui-demo.ts <start [--agent-tags] [--pdfs] [--asks] [--recordings] [--shots] [--addressed] [--contributors] [--picks] [--needs-you] | rebuild | pair | stop>",
    });
  }
});

const askSeeds = ["asks", "questions-pub", "questions-review"] as const;
const needsYouSeeds = ["needs-you", "needs-you-answered", "needs-you-options"] as const;
for (const [
  agentTags, pdfs, asks, recordings, expectedCalls, shots = false, addressed = false, contributors = false,
  picks = false, needsYou = false,
] of [
  [false, false, false, false, ["base", "reviewer", "issues"]],
  [true, false, false, false, ["base", "reviewer", "tags", "issues"]],
  [false, true, false, false, ["base", "reviewer", "issues", "pdfs"]],
  [true, true, false, false, ["base", "reviewer", "tags", "issues", "pdfs"]],
  [false, false, true, false, ["base", "reviewer", "issues", ...askSeeds]],
  [true, false, true, false, ["base", "reviewer", "tags", "issues", ...askSeeds]],
  [false, true, true, false, ["base", "reviewer", "issues", ...askSeeds, "pdfs"]],
  [true, true, true, false, ["base", "reviewer", "tags", "issues", ...askSeeds, "pdfs"]],
  [false, false, false, true, ["base", "reviewer", "issues", "recordings"]],
  [true, false, false, true, ["base", "reviewer", "tags", "issues", "recordings"]],
  [false, true, false, true, ["base", "reviewer", "issues", "pdfs", "recordings"]],
  [true, true, false, true, ["base", "reviewer", "tags", "issues", "pdfs", "recordings"]],
  [false, false, true, true, ["base", "reviewer", "issues", ...askSeeds, "recordings"]],
  [true, false, true, true, ["base", "reviewer", "tags", "issues", ...askSeeds, "recordings"]],
  [false, true, true, true, ["base", "reviewer", "issues", ...askSeeds, "pdfs", "recordings"]],
  [true, true, true, true, ["base", "reviewer", "tags", "issues", ...askSeeds, "pdfs", "recordings"]],
  [false, false, false, false, ["base", "reviewer", "issues", "shots"], true],
  [true, true, true, true, ["base", "reviewer", "tags", "issues", ...askSeeds, "pdfs", "recordings", "shots"], true],
  [false, false, false, false, ["base", "reviewer", "issues", "addressed"], false, true],
  [false, false, false, false, ["base", "reviewer", "issues", "contributors"], false, false, true],
  [false, false, true, false, ["base", "reviewer", "issues", ...askSeeds, "picks"], false, false, false, true],
  [false, false, false, false, [
    "base", "reviewer", "issues", ...needsYouSeeds,
  ], false, false, false, false, true],
  [true, true, true, true, [
    "base", "reviewer", "tags", "issues", ...askSeeds, "pdfs", "recordings", "shots", "addressed", "contributors",
  ], true, true, true],
  [true, true, true, true, [
    "base", "reviewer", "tags", "issues", ...askSeeds, "picks", "pdfs", "recordings", "shots", "addressed", "contributors",
    ...needsYouSeeds,
  ], true, true, true, true, true],
] as const) {
  const label = `agentTags=${agentTags}, pdfs=${pdfs}, asks=${asks}, recordings=${recordings}, ` +
    `shots=${shots}, addressed=${addressed}, contributors=${contributors}, picks=${picks}, needsYou=${needsYou}`;
  test(`start seed order with ${label}`, async () => {
    const calls: string[] = [];
    const context = {} as Parameters<DemoRound>[0];
    const base = { reviewId: "base-review" } as Awaited<ReturnType<typeof playRound>>;
    const reviewer = async () => ({});
    const tags = { agentItem: "agent-item", sharedItem: "shared-item" };
    const recordingReviews = { writeupReviewId: "recording-writeup", docReviewId: "recording-doc" };
    const shotReviews = { writeupReviewId: "shots-writeup", docReviewId: "shots-doc" };
    const round = startRound(agentTags, pdfs, asks, recordings, shots, addressed, contributors, picks, needsYou, {
      async playRound(received) {
        calls.push("base");
        assert.equal(received, context);
        return base;
      },
      makeReviewer(result) {
        calls.push("reviewer");
        assert.equal(result, base);
        return reviewer;
      },
      async seedAgentTags(received, review) {
        calls.push("tags");
        assert.equal(received, context);
        assert.equal(review, reviewer);
        return tags;
      },
      async seedIssueReview(received, review) {
        calls.push("issues");
        assert.equal(received, context);
        assert.equal(review, reviewer);
        return "issue-review";
      },
      async seedAskReview(received, review) {
        calls.push("asks");
        assert.equal(received, context);
        assert.equal(review, reviewer);
        return "ask-review";
      },
      async seedQuestionsPub(received, review) {
        calls.push("questions-pub");
        assert.equal(received, context);
        assert.equal(review, reviewer);
        return "questions-pub";
      },
      async seedQuestionsReview(received, review) {
        calls.push("questions-review");
        assert.equal(received, context);
        assert.equal(review, reviewer);
        return "questions-review";
      },
      async seedPicks(received, review, reviewId) {
        calls.push("picks");
        assert.equal(received, context);
        assert.equal(review, reviewer);
        assert.equal(reviewId, "ask-review");
      },
      async seedPdfReview(received) {
        calls.push("pdfs");
        assert.equal(received, context);
        return "pdf-review";
      },
      async seedRecordings(received) {
        calls.push("recordings");
        assert.equal(received, context);
        return recordingReviews;
      },
      async seedShots(received) {
        calls.push("shots");
        assert.equal(received, context);
        return shotReviews;
      },
      async seedAddressed(received, review) {
        calls.push("addressed");
        assert.equal(received, context);
        assert.equal(review, reviewer);
        return "addressed-review";
      },
      async seedContributors(received, review) {
        calls.push("contributors");
        assert.equal(received, context);
        assert.equal(review, reviewer);
        return "contributors-review";
      },
      async seedNeedsYou(received, review) {
        calls.push("needs-you");
        assert.equal(received, context);
        assert.equal(review, reviewer);
        return "needs-you-review";
      },
      async seedNeedsYouAnswered(received, review) {
        calls.push("needs-you-answered");
        assert.equal(received, context);
        assert.equal(review, reviewer);
        return "answered-review";
      },
      async seedNeedsYouOptions(received, review) {
        calls.push("needs-you-options");
        assert.equal(received, context);
        assert.equal(review, reviewer);
        return "options-review";
      },
    });
    const result = await round(context);
    assert.deepEqual(calls, expectedCalls);
    assert.equal(result.reviewId, base.reviewId);
    assert.equal(result.issueReviewId, "issue-review");
    assert.equal(result.askReviewId, asks ? "ask-review" : undefined);
    assert.equal(result.questionsPubId, asks ? "questions-pub" : undefined);
    assert.equal(result.questionsReviewId, asks ? "questions-review" : undefined);
    assert.equal(result.agentTags, agentTags ? tags : undefined);
    assert.equal(result.pdfReviewId, pdfs ? "pdf-review" : undefined);
    assert.equal(result.recordings, recordings ? recordingReviews : undefined);
    assert.equal(result.shots, shots ? shotReviews : undefined);
    assert.equal(result.addressedReviewId, addressed ? "addressed-review" : undefined);
    assert.equal(result.contributorsReviewId, contributors ? "contributors-review" : undefined);
    assert.equal(result.needsYouReviewId, needsYou ? "needs-you-review" : undefined);
    assert.equal(result.needsYouAnsweredReviewId, needsYou ? "answered-review" : undefined);
    assert.equal(result.needsYouOptionsReviewId, needsYou ? "options-review" : undefined);
  });
}

test("start prints the Ask, pub and review links after issue cards and before tags", () => {
  const demo = { origin: "http://127.0.0.1:40000", reviewId: "base", issueReviewId: "issues" };
  const lines = [
    "origin: http://127.0.0.1:40000",
    "review: http://127.0.0.1:40000/r/base",
    "issue cards: http://127.0.0.1:40000/r/issues",
  ];
  assert.deepEqual(startLines(demo), lines);
  assert.deepEqual(startLines({
    ...demo, askReviewId: "ask", agentTags: { agentItem: "agent", sharedItem: "shared" }, pdfReviewId: "pdf",
    questionsPubId: "watering", questionsReviewId: "reminders",
    recordings: { writeupReviewId: "gallery", docReviewId: "clip" },
    shots: { writeupReviewId: "shots", docReviewId: "views" },
    addressedReviewId: "uploads", contributorsReviewId: "loans", needsYouReviewId: "bulletin",
    needsYouAnsweredReviewId: "transfers", needsYouOptionsReviewId: "bakery",
  }), [
    ...lines,
    "ask: http://127.0.0.1:40000/r/ask",
    "questions pub: http://127.0.0.1:40000/r/watering",
    "questions review: http://127.0.0.1:40000/r/reminders",
    "agent tag: http://127.0.0.1:40000/r/agent",
    "shared tag: http://127.0.0.1:40000/r/shared",
    "pdf review: http://127.0.0.1:40000/r/pdf",
    "recording writeup: http://127.0.0.1:40000/r/gallery?tab=writeup",
    "recording doc: http://127.0.0.1:40000/r/clip?tab=docs&doc=doc.md",
    "shots writeup: http://127.0.0.1:40000/r/shots?tab=writeup",
    "shots doc: http://127.0.0.1:40000/r/views?tab=docs&doc=doc.md",
    "addressed: http://127.0.0.1:40000/r/uploads?rev=2&tab=comments",
    "contributors: http://127.0.0.1:40000/r/loans?tab=comments",
    "needs you: http://127.0.0.1:40000/r/bulletin?tab=writeup",
    "needs you answered: http://127.0.0.1:40000/r/transfers?rev=2&tab=writeup",
    "needs you options: http://127.0.0.1:40000/r/bakery?tab=writeup",
  ]);
});

test("the addressed demo answers seven threads before publishing the rewritten upload plan", async (t) => {
  const sealedRoot = mkdtempSync(join(tmpdir(), "recense-addressed-test-"));
  t.after(() => rmSync(sealedRoot, { recursive: true, force: true }));
  const snapshots: { plan: string; html: string; code: string }[] = [];
  const comments: CreateThreadRequest[] = [];
  const replies = new Map<string, string>();
  const base = "a".repeat(40);
  let commits = 0;
  let sent = false;
  const context = {
    sealedRoot, env: {},
    sealed: {
      git(_cwd: string, _env: unknown, command: string) {
        if (command === "commit") commits++;
        return ["", base, "b".repeat(40), "c".repeat(40)][commits];
      },
    },
    server: {
      async cli(args: string[], cwd: string) {
        if (args[0] === "publish") {
          const file = args[args.indexOf("--manifest") + 1];
          assert(file);
          const manifest = PublishManifest.parse(JSON.parse(readFileSync(file, "utf8")));
          assert.equal(manifest.base, base);
          assert.equal(manifest.head, (snapshots.length ? "c" : "b").repeat(40));
          assert.deepEqual(manifest.files.map(({ path, role, view }) => [path, role, view]), [
            ["src/retry.ts", "diff", undefined], ["docs/plan.md", "doc", undefined],
            ["docs/states.html", "doc", undefined], ["docs/plan.md", "doc", "source"],
          ]);
          if (snapshots.length) {
            assert.equal(args[args.indexOf("--review") + 1], "uploads");
            assert.equal(replies.size, 7);
          }
          const read = (path: string) => readFileSync(join(cwd, path), "utf8");
          snapshots.push({ plan: read("docs/plan.md"), html: read("docs/states.html"), code: read("src/retry.ts") });
          return JSON.stringify({ reviewId: "uploads" });
        }
        if (args[0] === "wait") {
          assert(sent);
          assert.equal(args[1], "uploads");
          return JSON.stringify({ kind: "go", comments: comments.map((_, i) => ({
            threadId: `thread-${i}`, id: `comment-${i}`,
          })).reverse() });
        }
        assert.equal(args[0], "reply");
        const [, id, status, outcome, body, text] = args;
        assert(id && outcome && text);
        assert.equal(status, "--status");
        assert.equal(body, "--body");
        replies.set(id, outcome);
        return "";
      },
    },
  } as unknown as Parameters<DemoRound>[0];
  const review = "/api/v1/reviews/uploads";
  const id = await seedAddressed(context, async (method, path, body) => {
    if (method === "GET") {
      assert.equal(path, `${review}/revisions/1`);
      const blocks = snapshots[0]?.plan.split("\n\n").map((text, index) => ({
        text, id: `doc-12345678-0000000${index}`,
      }));
      return { docs: [{ kind: "markdown", path: "docs/plan.md", blocks }] };
    }
    assert.equal(method, "POST");
    if (path === `${review}/threads`) {
      const comment = CreateThreadRequest.parse(body);
      assert.equal(comment.revision, 1);
      comments.push(comment);
      return { threadId: `thread-${comments.length - 1}` };
    }
    assert.equal(path, `${review}/sends`);
    assert.deepEqual(body, { revision: 1, kind: "go", mode: "fix-clear" });
    sent = true;
    return {};
  });
  assert.equal(id, "uploads");
  assert.equal(snapshots.length, 2);
  const [one, two] = snapshots;
  assert(one && two);
  assert.deepEqual(comments.map(({ target }, i) => {
    assert(target.kind === "lines" || target.kind === "doc-span" || target.kind === "html-span");
    const text = target.kind === "lines" ? target.lines.join("\n") : target.quote;
    const key = target.kind === "lines" ? "code" : target.kind === "doc-span" ? "plan" : "html";
    assert(one[key].includes(text));
    return [key, two[key].includes(text), replies.get(`comment-${i}`)];
  }), [
    ["plan", false, "fixed"], ["plan", true, "fixed"], ["plan", false, "explained"],
    ["html", true, "fixed"], ["html", false, "fixed"], ["code", false, "fixed"], ["plan", true, "explained"],
  ]);
});

test("the doc and review seeds reject a closed question or a Needs you row without a question", async (t) => {
  const sealedRoot = mkdtempSync(join(tmpdir(), "recense-questions-test-"));
  t.after(() => rmSync(sealedRoot, { recursive: true, force: true }));
  const base = "a".repeat(40);
  const context = {
    sealedRoot, env: {},
    sealed: { git: () => base },
    server: {
      async cli(args: string[], cwd: string) {
        const bytes = readFileSync(join(cwd, "questions.json"));
        if (args[1] === "--manifest") {
          const file = join(sealedRoot, "garden-reminders.json");
          assert.deepEqual(args, ["publish", "--manifest", file]);
          const manifest = PublishManifest.parse(JSON.parse(readFileSync(file, "utf8")));
          assert.equal(manifest.base, base);
          assert.equal(manifest.head, "worktree");
          assert(manifest.writeup.overview && manifest.writeup.tldr);
          assert.deepEqual(manifest.files.map(({ role }) => role), ["diff", "doc", "questions"]);
          for (const { path } of manifest.files) assert(readFileSync(join(cwd, path), "utf8").trim());
          const topics = new Set(manifest.topics.map(({ slug }) => slug));
          assert.equal(parseQuestionSet(bytes, topics).questions.length, 2);
          return JSON.stringify({ reviewId: "reminders" });
        }
        assert.deepEqual(args, [
          "publish", "watering.md", "--questions", "questions.json", "--title",
          "Weekend watering at the community garden", "--key", "watering-plan", "--json",
        ]);
        assert.match(readFileSync(join(cwd, "watering.md"), "utf8"), /^# /);
        const set = parseQuestionSet(bytes, new Set(), "publish");
        assert(set.intro && set.questions[0]?.context);
        assert.deepEqual(set.questions.map(({ type }) => type), ["yes-no", "one"]);
        assert.equal(set.questions[1]?.options?.filter(({ recommended }) => recommended).length, 1);
        return JSON.stringify({ reviewId: "watering" });
      },
    },
  } as unknown as Parameters<DemoRound>[0];
  await assert.rejects(seedQuestionsPub(context, async (method, path) => {
    assert.equal(method, "GET");
    assert.equal(path, "/api/v1/reviews/watering/revisions/1");
    return { questionSet: { questions: [{ open: true }, { open: false }] } };
  }), /two open questions/);
  await assert.rejects(seedQuestionsReview(context, async (method, path) => {
    assert.equal(method, "GET");
    assert.equal(path, "/api/v1/reviews/reminders/revisions/1");
    return {
      questionSet: { questions: [{ open: true }, { open: true }] },
      writeup: { needsYou: [{ question: { open: true } }, {}] },
    };
  }), /two open Needs you rows/);
});

test("the Needs you demo publishes three proposals and an open question in one code revision", async (t) => {
  const sealedRoot = mkdtempSync(join(tmpdir(), "recense-needs-you-test-"));
  t.after(() => rmSync(sealedRoot, { recursive: true, force: true }));
  const base = "a".repeat(40);
  const manifests: PublishManifest[] = [];
  const context = {
    sealedRoot, env: {},
    sealed: { git: () => base },
    server: {
      async cli(args: string[], cwd: string) {
        assert.equal(cwd, join(sealedRoot, "bulletin"));
        const file = join(sealedRoot, "bulletin.json");
        assert.deepEqual(args, ["publish", "--manifest", file]);
        const manifest = PublishManifest.parse(JSON.parse(readFileSync(file, "utf8")));
        assert.deepEqual(manifest.files.map(({ path, role }) => [path, role]), [
          ["src/summary.ts", "diff"], ["docs/weekly-summary.md", "doc"],
        ]);
        for (const { path } of manifest.files) assert(readFileSync(join(cwd, path), "utf8").trim());
        manifests.push(manifest);
        return JSON.stringify({ reviewId: "bulletin" });
      },
    },
  } as unknown as Parameters<DemoRound>[0];
  const id = await seedNeedsYou(context, async (method, path) => {
    assert.equal(method, "GET");
    assert.equal(path, "/api/v1/reviews/bulletin/revisions/1");
    return { writeup: manifests[0]?.writeup };
  });
  assert.equal(id, "bulletin");
  assert.equal(manifests.length, 1);
  const [manifest] = manifests;
  assert(manifest);
  assert.equal(manifest.base, base);
  assert.equal(manifest.head, "worktree");
  assert.equal(manifest.main, "writeup");
  assert.equal(manifest.topics.length, 2);
  const { overview, tldr, needsYou } = manifest.writeup;
  assert(overview && tldr && needsYou);
  assert.deepEqual(needsYou.map(({ kind }) => kind), ["decide", "accept", "confirm-drift", "answer"]);
  assert.equal(needsYou.filter(({ topic }) => topic).length, 3);
  assert(needsYou.every(({ text }) => text.length < 300));
  assert(needsYou.some(({ text }) => text.length >= 90));
  assert.deepEqual(needsYou.map(({ text }) => text.endsWith("?")), [false, false, false, true]);
});

test("the answered Needs you demo sends three answers and saves two more before revising", async (t) => {
  const sealedRoot = mkdtempSync(join(tmpdir(), "recense-transfers-test-"));
  t.after(() => rmSync(sealedRoot, { recursive: true, force: true }));
  const review = "/api/v1/reviews/transfers";
  const manifests: PublishManifest[] = [];
  const ids = ["fare", "window", "name"];
  const answers: CreateThreadRequest[] = [];
  const replies = new Map<string, string>();
  const drafts = new Map<string, AddCommentRequest>();
  let sent = false;
  const context = {
    sealedRoot, env: {}, sealed: { git: () => "" },
    server: {
      async cli(args: string[]) {
        if (args[0] === "publish") {
          const file = args[args.indexOf("--manifest") + 1];
          assert(file);
          if (manifests.length) {
            assert.equal(args[args.indexOf("--review") + 1], "transfers");
            assert.equal(replies.size, 3);
            assert.equal(drafts.size, 2);
          }
          manifests.push(PublishManifest.parse(JSON.parse(readFileSync(file, "utf8"))));
          return JSON.stringify({ reviewId: "transfers" });
        }
        if (args[0] === "wait") {
          assert(sent);
          assert.equal(args[1], "transfers");
          const comments = ids.map((questionId, index) => ({
            id: `comment-${questionId}`, threadId: `thread-${questionId}`,
            answer: { questionId, needsYou: manifests[0]?.writeup.needsYou?.[index]?.kind },
          }));
          return JSON.stringify({ kind: "go", comments: comments.reverse() });
        }
        const [command, id, status, outcome, body, reply] = args;
        assert.equal(command, "reply");
        assert.equal(status, "--status");
        assert.equal(body, "--body");
        assert(id && outcome && reply);
        replies.set(id, reply);
        return "";
      },
    },
  } as unknown as Parameters<DemoRound>[0];
  const id = await seedNeedsYouAnswered(context, async (method, path, body) => {
    if (method === "GET") {
      assert.equal(path, `${review}/revisions/${manifests.length}`);
      const current = manifests.length === 1 ? ids : ["window", "clock"];
      const needsYou = current.map((id) => ({ question: { id, open: !drafts.has(id) } }));
      const threads = Array.from(drafts, ([id, draft]) => ({
        id: `thread-${id}`, needsYou: manifests[0]?.writeup.needsYou?.[ids.indexOf(id)],
        comments: [{ author: "user", sent: false, ...draft }],
      }));
      return { writeup: { needsYou }, threads };
    }
    assert.equal(method, "POST");
    assert.equal(manifests.length, 1);
    if (path === `${review}/threads`) {
      assert(!sent);
      const answer = CreateThreadRequest.parse(body);
      assert.equal(answer.revision, 1);
      const questionId = ids[answers.length];
      assert.deepEqual(answer.target, { kind: "question", path: NEEDS_YOU_PATH, questionId });
      answers.push(answer);
      return { threadId: `thread-${questionId}` };
    }
    if (path === `${review}/sends`) {
      assert.deepEqual(body, { revision: 1, kind: "go" });
      assert.equal(answers.length, 3);
      sent = true;
      return {};
    }
    assert.equal(replies.size, 3);
    const questionId = ids.find((id) => path === `/api/v1/threads/thread-${id}/comments`);
    assert(questionId);
    drafts.set(questionId, AddCommentRequest.parse(body));
    return {};
  });
  assert.equal(id, "transfers");
  assert.equal(manifests.length, 2);
  const first = manifests[0]?.writeup.needsYou;
  const second = manifests[1]?.writeup.needsYou;
  assert.deepEqual(first?.map(({ kind }) => kind), ["accept", "decide", "answer"]);
  assert.deepEqual(answers.map(({ answer, body }) => [answer?.choices, Boolean(body)]), [
    [["yes"], false], [["no"], true], [[], true],
  ]);
  assert.match(replies.get("comment-name") ?? "", /City transfer/);
  assert.deepEqual(drafts.get("window"), { revision: 1, answer: { choices: ["yes"] }, body: "" });
  assert.deepEqual(drafts.get("name")?.answer?.choices, []);
  assert(drafts.get("name")?.body);
  assert.equal(second?.length, 2);
  assert.deepEqual(second?.[0], first?.[1]);
  assert(!first?.some(({ text }) => text === second?.[1]?.text));
});

test("the Needs you options demo pairs short and long choices with two plain proposals", async (t) => {
  const sealedRoot = mkdtempSync(join(tmpdir(), "recense-bakery-test-"));
  t.after(() => rmSync(sealedRoot, { recursive: true, force: true }));
  const manifests: PublishManifest[] = [];
  const context = {
    sealedRoot, env: {}, sealed: { git: () => "" },
    server: {
      async cli(args: string[], cwd: string) {
        assert.equal(cwd, join(sealedRoot, "bakery"));
        const file = join(sealedRoot, "bakery.json");
        assert.deepEqual(args, ["publish", "--manifest", file, "--key", "bakery"]);
        const input = JSON.parse(readFileSync(file, "utf8"));
        manifests.push(PublishManifest.parse(input));

        // Check the original rows because older manifest parsers drop options.
        const rows: { options?: unknown }[] = input.writeup.needsYou;
        const [short, proposal, long, accept] = rows.map(({ options }) => Question.shape.options.parse(options));
        assert.equal(proposal, undefined);
        assert.equal(accept, undefined);
        assert(short && long);
        assert.equal(short.length, 2);
        assert.equal(long.length, 6);
        for (const options of [short, long])
          assert.equal(options.filter(({ recommended }) => recommended).length, 1);
        assert(short.every(({ label }) => label.length <= 20));
        assert(long.every(({ label }) => label.length >= 80 && label.length <= 120));
        assert(long.some(({ label }) => label.length === 120));
        return JSON.stringify({ reviewId: "bakery" });
      },
    },
  } as unknown as Parameters<DemoRound>[0];
  const id = await seedNeedsYouOptions(context, async (method, path) => {
    assert.equal(method, "GET");
    assert.equal(path, "/api/v1/reviews/bakery/revisions/1");
    return { writeup: manifests[0]?.writeup };
  });
  assert.equal(id, "bakery");
  assert.equal(manifests.length, 1);
  assert.equal(manifests[0]?.main, "writeup");
  const rows = manifests[0]?.writeup.needsYou;
  assert.deepEqual(rows?.map(({ kind }) => kind), ["decide", "decide", "decide", "accept"]);
  assert.deepEqual(rows?.map(({ text }) => text.endsWith("?")), [true, false, true, false]);
});

test("the shots demo publishes the same three viewports in a doc and writeup, plus two single pairs and a pinned shot", async (t) => {
  const sealedRoot = mkdtempSync(join(tmpdir(), "recense-shots-test-"));
  t.after(() => rmSync(sealedRoot, { recursive: true, force: true }));
  const folder = join(sealedRoot, "shots");
  const calls: string[][] = [];
  const result = await seedShots({
    sealedRoot, sealed: { git() {} }, env: {},
    server: {
      async cli(args: string[], cwd: string) {
        assert.equal(cwd, folder);
        calls.push(args);
        return JSON.stringify({ reviewId: args.includes("--manifest") ? "writeup" : "doc" });
      },
    },
  } as unknown as Parameters<DemoRound>[0]);
  assert.deepEqual(result, { docReviewId: "doc", writeupReviewId: "writeup" });
  const file = join(sealedRoot, "shots.json");
  assert.deepEqual(calls, [
    ["publish", folder, "--json"],
    ["publish", "--manifest", file, "--key", "shots-demo"],
  ]);
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  const paragraphs = manifest.writeup.overview.split("\n\n");
  assert.equal(paragraphs.length, 4);
  assert.equal(paragraphs[3], "![Save on a phone](media/after-phone.png)");
  assert.equal(readFileSync(join(folder, "doc.md"), "utf8").split("\n\n")[1]?.trim(), paragraphs[0]);
  const dimensions = new Map<string, number[]>();
  const contents = new Set<string>();
  for (const { path, pins } of manifest.media) {
    if (path === "media/after-desktop.png" || path === "media/after-phone.png") {
      const [x, y, width, titleX] = path.includes("desktop") ? [200, 600, 880, 464] : [32, 644, 326, 130];
      assert.deepEqual(pins, [
        { x, y, width, height: 60, note: "Save now follows the last field." },
        { x: titleX, y: 115, note: "The title stays in place." },
      ]);
    } else assert.equal(pins, undefined);
    const png = readFileSync(join(folder, path));
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    dimensions.set(path, [png.readUInt32BE(16), png.readUInt32BE(20)]);
    contents.add(createHash("sha256").update(png).digest("hex"));
  }
  assert.equal(contents.size, dimensions.size);
  const desktop = [1280, 800];
  const phone = [390, 844];
  const shots = (paragraph: string) => {
    assert.match(paragraph, /\n[^!\n]+$/);
    return [...paragraph.matchAll(/!\[([^\]]+)\]\(([^)]+)\)/g)].map(([, alt, path]) => [alt, dimensions.get(path ?? "")]);
  };
  assert.deepEqual(shots(paragraphs[0]), [
    ["Before, desktop", desktop], ["After, desktop", desktop],
    ["Before, phone", phone], ["After, phone", phone], ["Diff, phone", phone],
    ["Before, phone dark", phone], ["After, phone dark", phone],
  ]);
  assert.deepEqual(shots(paragraphs[1]), [["Before", desktop], ["After", desktop]]);
  assert.deepEqual(shots(paragraphs[2]), [["Before", desktop], ["After", [1280, 960]]]);
});

test("the PDF review links to the samples and embeds PDFs in Markdown and HTML", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "recense-pdf-review-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const manifest = JSON.parse(readFileSync(writePdfReview(folder), "utf8"));
  assert.equal(manifest.title, "PDF resources");
  assert.deepEqual(manifest.resources, [{ path: "specs/field-guide.pdf" }]);
  assert.match(manifest.writeup.overview, /\]\(specs\/field-guide\.pdf\)/);
  assert.deepEqual(manifest.files, [{ path: "viewer-notes.md", role: "doc" }, { path: "survey.html", role: "doc" }]);
  const notes = readFileSync(join(folder, "viewer-notes.md"), "utf8");
  assert.match(notes, /\]\(specs\/hostile\.pdf\)/);
  const paragraphs = notes.trim().split("\n\n");
  assert(paragraphs.includes("![Synthetic field guide](specs/field-guide.pdf)"));
  assert(paragraphs.includes("![Damaged scan](specs/damaged-scan.pdf)"));
  const transect = "specs/archive/2026/field-surveys/eastern-ridge/transect-notes.pdf";
  assert(paragraphs.includes(`![Transect notes](${transect})`));
  assert.deepEqual(pdfInfo(readFileSync(join(folder, transect))), { title: "Transect notes", pages: 1 });
  const ridge = "specs/ארכיון/סקרים/2026/ridge-notes.pdf";
  assert.equal(paragraphs[paragraphs.indexOf(`![Transect notes](${transect})`) + 1], `![Ridge notes](${ridge})`);
  assert.deepEqual(pdfInfo(readFileSync(join(folder, ridge))), { title: "Ridge notes", pages: 1 });
  const survey = readFileSync(join(folder, "survey.html"), "utf8");
  assert.match(survey, /href="specs\/survey-card\.pdf"/);
  assert(survey.includes('<embed src="specs/survey-card.pdf" type="application/pdf" width="600" height="400">'));
  assert(survey.includes(`<embed src="${transect}" type="application/pdf" width="600" height="400">`));
  const guide = readFileSync(join(folder, "specs", "field-guide.pdf"));
  assert(guide.length >= 9_000_000 && guide.length <= 11_000_000);
  assert.deepEqual(pdfInfo(guide), { title: "Synthetic field guide", pages: 20 });
  assert.deepEqual(pdfInfo(readFileSync(join(folder, "specs", "hostile.pdf"))), { title: "Hostile sample", pages: 1 });
  assert.deepEqual(pdfInfo(readFileSync(join(folder, "specs", "survey-card.pdf"))), { title: null, pages: 1 });
  const damaged = readFileSync(join(folder, "specs", "damaged-scan.pdf"));
  assert.match(damaged.toString("ascii"), /^%PDF-1\.7\n/);
  assert.deepEqual(pdfInfo(damaged), { title: null, pages: null });
});

test("the process start tick count follows the complete command name", () => {
  const stat = "123 (a ) name)) S 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 987654 23";
  assert.equal(procStartTicks(stat), "987654");
});

const selfStat = `/proc/${process.pid}/stat`;
test("the process identity uses field 22 from procfs", { skip: !existsSync(selfStat) }, () => {
  const fields = readFileSync(selfStat, "utf8").replace(/\([\s\S]*\)/, "(comm)").split(" ");
  assert.ok(fields[21]);
  assert.match(fields[21], /^\d+$/);
  assert.equal(processStarted(process.pid), `ticks:${fields[21]}`);
});

test("the process identity uses ps without procfs", { skip: existsSync(selfStat) }, () => {
  const started = execFileSync("ps", ["-o", "lstart=", "-p", String(process.pid)], {
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C", TZ: "UTC" }, encoding: "utf8",
  }).trim();
  assert.equal(processStarted(process.pid), `lstart:${started}`);
});

function writeWeb(dist: string, version: string) {
  mkdirSync(join(dist, "assets"), { recursive: true });
  writeFileSync(join(dist, "index.html"), `<!doctype html><title>${version}</title>`);
  writeFileSync(join(dist, "assets", "app.js"), `document.title = '${version}'`);
  writeFileSync(join(dist, "pub-frame.css"), `/* ${version} */`);
}

async function buildDemo(top: string) {
  // CI has no checkout build. Use the CLI and worker entries from apps/recense/build.ts.
  await build({
    entryPoints: {
      recense: join(recense, "src", "cli.ts"),
      "publish-worker": join(recense, "src", "server", "publish", "worker.ts"),
    },
    outdir: join(top, "apps", "recense", "dist"),
    outExtension: { ".js": ".mjs" },
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    external: ["node:*"],
  });
  writeWeb(join(top, "apps", "web", "dist"), "first");
}

function controllerEnv(parentEnv: NodeJS.ProcessEnv) {
  const env = { ...parentEnv };
  // Keep the sealed session cookie out of debug logs and proxy requests.
  for (const key of [
    "NODE_DEBUG", "NODE_DEBUG_NATIVE", "NODE_USE_ENV_PROXY",
    "HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "NO_PROXY", "no_proxy",
  ]) delete env[key];
  return env;
}

test("the controller drops inherited debug and proxy settings", () => {
  const parent = { NODE_DEBUG: "http,net", HTTP_PROXY: "http://proxy.invalid", PATH: "/bin" };
  assert.deepEqual(controllerEnv(parent), { PATH: "/bin" });
});

function forkController(top: string, port: number, ...args: string[]) {
  const child = fork(join(import.meta.dirname, "fixtures", "ui-demo-controller.ts"), [
    top, String(port), ...args,
  ], { execArgv: [], env: controllerEnv(process.env) });
  const exited = once(child, "exit");
  const ready = Promise.race([
    once(child, "message"),
    exited.then(([code]) => { throw new Error(`Demo exited before publishing: ${code}`); }),
  ]);
  return { child, ready, exited };
}

function demoWatchdog(timeout: number, status: () => { phase: string; child?: ChildProcess }) {
  // The runner can time out while the test body is still waiting on a live resource.
  return setTimeout(() => {
    const { phase, child } = status();
    const resources = JSON.stringify(process.getActiveResourcesInfo());
    writeSync(2, `UI demo stalled after ${phase}. Active resources: ${resources}\n`);
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGINT");
    process.exit(1);
  }, timeout).unref();
}

function itemTags(root: string, id: string) {
  const out = execFileSync(process.execPath, [join(root, "app", "recense.mjs"), "tags", id, "--json"], {
    cwd: root, env: childEnvironment(root, process.platform), encoding: "utf8", timeout: 10_000,
  });
  return JSON.parse(out).tags;
}

async function listen() {
  const listener = createServer((socket) => socket.end());
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  assert(address && typeof address === "object");
  return {
    port: address.port,
    close: () => new Promise<void>((done, reject) => {
      listener.close((error) => error ? reject(error) : done());
    }),
  };
}

test("stop handles absent and stale state and refuses a live pid without ownership", async (t) => {
  const top = mkdtempSync(join(tmpdir(), "recense-ui-stop-test-"));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  mkdirSync(join(top, ".wt"));
  const file = join(top, ".wt", "ui-demo.json");
  const port = 40000;
  const calls: (string | number | undefined)[] = [];
  const probe = t.mock.method(process, "kill", (_pid: number, signal?: string | number) => {
    calls.push(signal);
    assert.equal(signal, 0);
    throw Object.assign(new Error("Gone"), { code: "ESRCH" });
  });
  const log = t.mock.method(console, "log", () => {});
  await stop(top, port);
  assert.ok(log.mock.calls[0]);
  assert.match(log.mock.calls[0].arguments.join(" "), /no UI demo runs/i);
  assert.deepEqual(calls, []);
  const stale = { phase: "starting", pid: 12345, started: "previous start", port };
  writeFileSync(file, JSON.stringify(stale));
  await stop(top, port);
  assert(!existsSync(file));
  assert.deepEqual(calls, [0]);
  assert.ok(log.mock.calls[1]);
  assert.match(log.mock.calls[1].arguments.join(" "), /cleaned up a stale UI demo/i);
  probe.mock.mockImplementation((_pid: number, signal?: string | number) => {
    assert.equal(signal, 0);
    throw Object.assign(new Error("Denied"), { code: "EPERM" });
  });
  const reused = { ...stale, pid: process.pid };
  writeFileSync(file, JSON.stringify(reused));
  await stop(top, port);
  assert(!existsSync(file));
  writeFileSync(file, JSON.stringify(reused));
  await assert.rejects(startDemo(top, undefined, port), /Run pnpm build first/);
  assert(!existsSync(file));

  writeFileSync(file, JSON.stringify({ ...reused, root: top }));
  await assert.rejects(stop(top, port), /private UI demo folder/);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { ...reused, root: top });

  const root = mkdtempSync(join(realpathSync(tmpdir()), "recense-ui-demo-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "recense"));
  const serverFile = join(root, "recense", "server.json");
  const server = { pid: process.pid, url: `http://127.0.0.1:${port}` };
  writeFileSync(serverFile, JSON.stringify(server));
  writeFileSync(file, JSON.stringify({ ...stale, root }));
  const other = join(top, "other-worktree");
  mkdirSync(other);
  for (const worktree of [undefined, realpathSync(other)]) {
    if (worktree) writeFileSync(join(root, "worktree"), worktree);
    await assert.rejects(stop(top, port), /does not belong to this worktree/);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { ...stale, root });
    assert.deepEqual(JSON.parse(readFileSync(serverFile, "utf8")), server);
  }
  writeFileSync(join(root, "worktree"), realpathSync(top));
  await stop(top, port);
  assert(!existsSync(root));
  assert(!existsSync(file));
  writeFileSync(file, JSON.stringify({ ...stale, root }));
  await stop(top, port);
  assert(!existsSync(file));

  writeFileSync(file, JSON.stringify({
    phase: "running", pid: process.pid, started: processStarted(process.pid), port, origin: "wrong",
    root, reviewId: "demo", build: 0,
  }));
  await assert.rejects(stop(top, port), /worktree's port/);
  assert(existsSync(file));
});

test("stop cannot signal an unrelated live owner or a server on another port", async (t) => {
  const top = mkdtempSync(join(tmpdir(), "recense-ui-stop-test-"));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  mkdirSync(join(top, ".wt"));
  const file = join(top, ".wt", "ui-demo.json");
  const port = 40000;
  const root = mkdtempSync(join(realpathSync(tmpdir()), "recense-ui-demo-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const child = spawn(process.execPath, [
    "-e", "setInterval(() => {}, 60_000); process.send('ready')", join(root, "app", "recense.mjs"),
  ], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(child, "exit");
  try {
    const [message] = await Promise.race([once(child, "message"), exited]);
    assert.equal(message, "ready");
    assert(child.pid);
    const kill = process.kill.bind(process);
    t.mock.method(process, "kill", (pid: number, signal?: NodeJS.Signals | 0) => {
      assert.equal(signal, 0);
      return kill(pid, signal);
    });
    const forged = { phase: "starting", pid: child.pid, started: processStarted(child.pid), port };
    writeFileSync(file, JSON.stringify(forged));
    const refused = assert.rejects(stop(top, port, 200), /Timed out waiting for the UI demo/);
    const request = `${file}.stop`;
    assert.equal(statSync(request).mode & 0o777, 0o600);
    assert.match(readFileSync(request, "utf8"), /^[\da-f-]{36}$/);
    await refused;
    assert(kill(child.pid, 0));
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), forged);
    assert(!existsSync(request));

    const otherPort = port + 1;
    mkdirSync(join(root, "recense"));
    writeFileSync(join(root, "worktree"), realpathSync(top));
    writeFileSync(join(root, "recense", "server.json"), JSON.stringify({
      pid: child.pid, url: `http://127.0.0.1:${otherPort}`,
    }));
    writeFileSync(file, JSON.stringify({
      ...forged, pid: process.pid, started: "previous start", port: otherPort, root,
    }));
    await stop(top, port);
    assert(kill(child.pid, 0));
    assert(!existsSync(root));
    assert(!existsSync(file));
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  }
});

test("stale cleanup retains an unreaped server's state and succeeds on retry", async (t) => {
  const tmpDir = realpathSync(tmpdir());
  const top = mkdtempSync(join(tmpDir, "recense-ui-stop-test-"));
  const root = mkdtempSync(join(tmpDir, "recense-ui-demo-"));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const port = 40000;
  mkdirSync(join(top, ".wt"));
  mkdirSync(join(root, "recense"));
  writeFileSync(join(root, "worktree"), realpathSync(top));
  const file = join(top, ".wt", "ui-demo.json");
  writeFileSync(file, JSON.stringify({
    phase: "starting", pid: process.pid, started: "previous start", port, root,
  }));
  const server = spawn(process.execPath, [
    "-e",
    "process.on('SIGTERM', () => {}); setTimeout(process.exit, 10_000, 1); process.send('ready')",
    join(root, "app", "recense.mjs"),
  ], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(server, "exit");
  try {
    const [message] = await Promise.race([once(server, "message"), exited]);
    assert.equal(message, "ready");
    writeFileSync(join(root, "recense", "server.json"), JSON.stringify({
      pid: server.pid, url: `http://127.0.0.1:${port}`,
    }));
    // Advance past the grace period between deadline checks.
    let now = Date.now();
    const clock = t.mock.method(Date, "now", () => (now += 10_001));
    const kill = process.kill.bind(process);
    let keepAlive = true;
    const signals = t.mock.method(process, "kill", (pid: number, signal?: NodeJS.Signals | 0) => {
      if (signal !== 0) assert.equal(pid, server.pid);
      if (signal === "SIGKILL") {
        if (keepAlive) return true;
        clock.mock.restore();
      }
      return kill(pid, signal);
    });
    const saved = readFileSync(file, "utf8");
    await assert.rejects(stop(top, port), {
      message: `Timed out waiting for UI demo server pid ${server.pid} to exit after SIGKILL`,
    });
    assert(existsSync(root));
    assert.equal(readFileSync(file, "utf8"), saved);
    keepAlive = false;
    signals.mock.resetCalls();
    await stop(top, port);
    assert.deepEqual(signals.mock.calls.map((call) => call.arguments).filter(([, sig]) => sig), [
      [server.pid, "SIGTERM"], [server.pid, "SIGKILL"],
    ]);
    assert.deepEqual(await exited, [null, "SIGKILL"]);
    assert(!existsSync(root));
    assert(!existsSync(file));
  } finally {
    if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
    await exited;
  }
});

test("the checkout build records its group before running and kills it on timeout", async (t) => {
  const top = mkdtempSync(join(tmpdir(), "recense-web-build-test-"));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const pnpm = join(top, "pnpm");
  const path = process.env.PATH;
  try {
    process.env.PATH = `${top}:/usr/bin:/bin`;
    writeFileSync(pnpm, '#!/bin/sh\ncp owner started && echo "$$" > pid\n', { mode: 0o700 });
    await buildWeb(top, new AbortController().signal, 10_000, top);
    assert.deepEqual(JSON.parse(readFileSync(join(top, "started"), "utf8")), {
      pid: process.pid, group: Number(readFileSync(join(top, "pid"), "utf8")),
    });
    writeFileSync(pnpm, "#!/bin/sh\nexec sleep 60\n");
    await assert.rejects(buildWeb(top, new AbortController().signal, 100), /timed out/);
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
  }
});

async function checkSealedSeed<T>(mode: string, verify: (demo: T & { root: string }) => void) {
  const top = mkdtempSync(join(realpathSync(tmpdir()), "recense-demo-test-"));
  let run: ReturnType<typeof forkController> | undefined;
  let phase = "setup";
  const watchdog = demoWatchdog(75_000, () => ({ phase, child: run?.child }));
  try {
    mkdirSync(join(top, ".wt"));
    await buildDemo(top);
    const listener = await listen();
    const { port } = listener;
    await listener.close();
    run = forkController(top, port, mode);
    phase = "controller started";
    const [demo] = await run.ready;
    verify(demo);
    phase = `${mode} verified`;
    await stop(top, port);
    assert.deepEqual(await run.exited, [130, null]);
    assert(!existsSync(demo.root));
    assert(!existsSync(join(top, ".wt", "ui-demo.json")));
  } finally {
    if (run && run.child.exitCode === null && run.child.signalCode === null) run.child.kill("SIGTERM");
    await run?.exited;
    clearTimeout(watchdog);
    rmSync(top, { recursive: true, force: true });
  }
}

test("the sealed demo seeds agent and shared tags", { timeout: 60_000 }, async () => {
  await checkSealedSeed<{
    agentItem: string; sharedItem: string; tagList: { tags: { name: string; createdBy: string }[] };
  }>("agent-tags", (demo) => {
    assert.deepEqual(itemTags(demo.root, demo.agentItem), [{ name: "needs-docs", addedBy: ["agent"] }]);
    assert.deepEqual(itemTags(demo.root, demo.sharedItem), [{ name: "follow-up", addedBy: ["reviewer", "agent"] }]);
    assert.deepEqual(Object.fromEntries(demo.tagList.tags.map((tag) => [tag.name, tag.createdBy])),
      { "needs-docs": "agent", "follow-up": "reviewer" });
  });
});

test("the sealed demo seeds issue cards in the release checklist", { timeout: 60_000 }, async () => {
  await checkSealedSeed<{
    issueReviewId: string; issueView: Pick<RevisionView, "repoUrl" | "issueRefs" | "docs" | "threads">;
  }>("issue-cards", ({ issueReviewId, issueView }) => {
    assert.equal(typeof issueReviewId, "string");
    assert.equal(issueView.repoUrl, "https://git.example.test/example/field-notes");
    assert(new URL(issueView.repoUrl).hostname.endsWith(".test"));
    assert.deepEqual(issueView.issueRefs, [
      { number: 41, title: "Move the installer links to the download page", state: "open" },
      { number: 38, title: "Load the first review before every doc is ready", state: "merged" },
      { number: 35, title: "Show the release date beside each version", state: "closed" },
    ]);
    const doc = issueView.docs.find((doc) => doc.path === "release-checklist.md");
    assert(doc?.kind === "markdown");
    const anchors = doc.blocks.flatMap((block) => block.html.match(/<a\b[^>]*>/g) ?? []);
    for (const [issue, href] of [
      [' data-recense-issue="41"', ' href="https://git.example.test/example/field-notes/issues/41"'],
      [' data-recense-issue="38"', ' href="https://git.example.test/example/field-notes/issues/38"'],
      [' data-recense-issue="35"', ' href="https://git.example.test/example/field-notes/issues/35"'],
    ] as const) {
      assert(anchors.some((anchor) => anchor.includes(issue) && anchor.includes(href)), `Missing link with${issue}`);
    }
    assert(issueView.threads.some((thread) => thread.comments.some((comment) =>
      comment.author === "user" && comment.body === "Does #41 need to land before this release?")));
  });
});

async function demoTestReviewer({ sealed, entry, sealedRoot, env, server }: Parameters<DemoRound>[0]) {
  const { port, origin } = server;
  assert.equal(origin, sealedOrigin(port));
  const link = await sealed.pairingLink(entry, sealedRoot, env, origin);
  async function send(method: string, path: string, body?: unknown, cookie?: string) {
    assert(path.startsWith("/api/v1/"));
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = request({
        host: "127.0.0.1", port, path, method, agent: false, signal: AbortSignal.timeout(10_000),
      }, resolve);
      req.once("error", reject);
      req.setHeader("Origin", origin);
      req.setHeader("Content-Type", "application/json");
      if (cookie) req.setHeader("Cookie", cookie);
      req.end(JSON.stringify(body));
    });
    const chunks: Buffer[] = [];
    for await (const chunk of response) chunks.push(chunk);
    assert(response.statusCode && response.statusCode >= 200 && response.statusCode < 300,
      `Sealed reviewer ${method} ${path} returned ${response.statusCode}`);
    const data = response.statusCode === 204 ? {} : JSON.parse(Buffer.concat(chunks).toString());
    return { data, cookies: response.headers["set-cookie"] };
  }
  const session = await send("POST", "/api/v1/session", { secret: new URL(link).hash.slice(1) });
  const cookie = session.cookies?.find((line) => line.startsWith("recense_session="))?.split(";")[0];
  assert(cookie, "Expected a sealed reviewer session");
  return async (method: string, path: string, body?: unknown) => (await send(method, path, body, cookie)).data;
}

async function startTestDemo(t: TestContext, round: Parameters<typeof startDemo>[1]) {
  const top = mkdtempSync(join(realpathSync(tmpdir()), "recense-demo-test-"));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  mkdirSync(join(top, ".wt"));
  await buildDemo(top);
  const listener = await listen();
  await listener.close();
  return startDemo(top, round, listener.port);
}

test("the sealed demo places two contributors' comments and one owner's note", { timeout: 60_000 }, async (t) => {
  const demo = await startTestDemo(t, async (context) => {
    const reviewer = await demoTestReviewer(context);
    const reviewId = await seedContributors(context, reviewer);
    const review = `/api/v1/reviews/${reviewId}`;
    const { grants } = await reviewer("GET", `${review}/grants`);
    assert.equal(grants.length, 1);
    assert.equal(grants[0].contributors, 2);
    const { threads } = await reviewer("GET", `${review}/revisions/1`) as RevisionView;
    const notes = threads.map(({ target, comments, placement, state }) => {
      assert.equal(state, "open");
      assert.equal(placement.status, "placed");
      assert.equal(comments.length, 1);
      const [comment] = comments;
      assert(comment);
      assert.equal(comment.sent, false);
      return [comment.author, comment.contributor?.label, target.kind];
    });
    assert.deepEqual(notes.sort(), [
      ["contributor", "Catalog", "file"],
      ["contributor", "Catalog", "lines"],
      ["contributor", "Catalog", "topic"],
      ["contributor", "Library desk", "doc-span"],
      ["contributor", "Library desk", "html-span"],
      ["contributor", "Library desk", "writeup-span"],
      ["user", undefined, "doc-span"],
    ]);
    return { reviewId, contributorsReviewId: reviewId };
  });
  try {
    assert.equal(demo.contributorsReviewId, demo.reviewId);
  } finally {
    await demo.stop();
  }
});

test("the picks seed posts three opinions on the same Ask with a pick code", async (t) => {
  const sealedRoot = mkdtempSync(join(tmpdir(), "recense-picks-test-"));
  t.after(() => rmSync(sealedRoot, { recursive: true, force: true }));
  const batches: ContributionBatch[] = [];
  const context = {
    sealedRoot,
    server: {
      async cli(args: string[]) {
        assert.deepEqual(args.slice(0, 5), ["opinion", "/r/export", "--code", "test-code", "--post"]);
        const file = args[5];
        assert(file);
        const batch = ContributionBatch.parse(JSON.parse(readFileSync(file, "utf8")));
        batches.push(batch);
        return JSON.stringify({ posted: batch.comments.map((_, at) => ({ at })), refused: [] });
      },
    },
  };
  await seedPicks(context, async (method, path, body) => {
    assert.equal(method, "POST");
    assert.equal(path, "/api/v1/reviews/export/grants");
    assert.deepEqual(body, { scopes: ["comment", "pick"] });
    return { code: "test-code" };
  }, "export");
  assert.equal(new Set(batches.map(({ label }) => label)).size, 3);
  const picks = batches.flatMap(({ revision, comments }) => comments.map(({ target, pick }) => {
    assert.equal(revision, 2);
    assert(target.kind === "question" && pick);
    assert.equal(target.path, "questions.json");
    return [target.questionId, ...pick.choices.toSorted()];
  }));
  assert.deepEqual(picks.sort(), [
    ["export-columns", "branch", "title"], ["export-columns", "branch", "title"],
    ["export-format", "csv"], ["export-format", "csv"], ["export-format", "json"],
    ["export-next", "yes"], ["export-next", "yes"], ["export-next", "yes"],
  ]);
});

test("the sealed Needs you demo keeps one answer and a draft on a removed row", { timeout: 60_000 }, async (t) => {
  const demo = await startTestDemo(t, async (context) => {
    const reviewer = await demoTestReviewer(context);
    const needsYouReviewId = await seedNeedsYou(context, reviewer);
    const needsYouAnsweredReviewId = await seedNeedsYouAnswered(context, reviewer);
    const needsYouOptionsReviewId = await seedNeedsYouOptions(context, reviewer);
    assert.equal(new Set([needsYouReviewId, needsYouAnsweredReviewId, needsYouOptionsReviewId]).size, 3);
    const review = `/api/v1/reviews/${needsYouAnsweredReviewId}`;
    const first = await reviewer("GET", `${review}/revisions/1`) as RevisionView;
    const second = await reviewer("GET", `${review}/revisions/2`) as RevisionView;
    const rows = first.writeup.needsYou;
    assert(rows);
    assert.deepEqual(rows.map(({ kind }) => kind), ["accept", "decide", "answer"]);
    for (const [i, row] of rows.entries()) {
      assert(row.question);
      const thread = second.threads.find(({ target }) =>
        target.kind === "question" && target.questionId === row.question?.id);
      assert.equal(thread?.needsYou?.kind, row.kind);
      const [answer, reply, draft] = thread.comments;
      assert.equal(answer?.sentOn, 1);
      assert.deepEqual(answer.answer?.choices.map(({ id }) => id), [["yes"], ["no"], []][i]);
      assert.equal(Boolean(answer.body), i !== 0);
      assert.equal(reply?.author, "agent");
      assert(reply.body && reply.outcome);
      if (row.kind === "accept") assert.equal(draft, undefined);
      else {
        assert.equal(draft?.sent, false);
        assert.equal(draft.author, "user");
        if (row.kind === "answer") assert(draft.body && draft.body !== answer.body);
        else {
          assert.equal(thread.questionChanged, undefined);
          assert.deepEqual(draft.answer?.choices, [{ id: "yes", label: "Accept" }]);
        }
      }
    }
    const current = second.writeup.needsYou;
    assert.deepEqual(current?.map(({ question }) => question?.open), [false, true]);
    assert.equal(current?.[0]?.question?.id, rows[1]?.question?.id);
    assert(!rows.some(({ question }) => question?.id === current?.[1]?.question?.id));
    assert.equal((await reviewer("GET", review)).needsYouCount, 1);
    return { reviewId: needsYouReviewId, needsYouReviewId, needsYouAnsweredReviewId, needsYouOptionsReviewId };
  });
  try {
    assert.equal(demo.needsYouReviewId, demo.reviewId);
    assert(demo.needsYouAnsweredReviewId);
    assert(demo.needsYouOptionsReviewId);
  } finally {
    await demo.stop();
  }
});

test("the sealed demo leaves two questions open alongside a doc and a review", { timeout: 60_000 }, async (t) => {
  const demo = await startTestDemo(t, async (context) => {
    const reviewer = await demoTestReviewer(context);
    const questionsPubId = await seedQuestionsPub(context, reviewer);
    const questionsReviewId = await seedQuestionsReview(context, reviewer);
    assert.notEqual(questionsPubId, questionsReviewId);
    for (const [id, kind] of [[questionsPubId, "publish"], [questionsReviewId, "review"]] as const) {
      const path = `/api/v1/reviews/${id}`;
      const item = await reviewer("GET", path);
      assert.equal(item.kind, kind);
      assert.equal(item.openQuestions, 2);
      const view = await reviewer("GET", `${path}/revisions/1`) as RevisionView;
      assert.deepEqual(view.questionSet?.questions.map(({ open }) => open), [true, true]);
      assert.deepEqual(view.threads, []);
      assert.deepEqual(view.docs.map(({ kind }) => kind), ["markdown"]);
      if (kind === "publish") {
        assert.equal(view.main, view.docs[0]?.path);
        assert(view.questionSet?.intro?.length);
        const [check, choice] = view.questionSet.questions;
        assert.equal(check?.type, "yes-no");
        assert(check.context?.length);
        assert.equal(choice?.type, "one");
        assert.equal(choice.options?.filter(({ recommended }) => recommended).length, 1);
      } else {
        assert.equal(item.needsYouCount, 2);
        assert.equal(view.main, "writeup");
        assert.equal(view.topics.length, 1);
        assert.deepEqual(view.files.map(({ role }) => role).sort(), ["diff", "doc"]);
        assert.deepEqual(view.writeup.needsYou?.map(({ kind, question }) => [kind, question?.open]), [
          ["decide", true], ["accept", true],
        ]);
      }
    }
    return { reviewId: questionsPubId, questionsPubId, questionsReviewId };
  });
  try {
    assert.equal(demo.questionsPubId, demo.reviewId);
    assert(demo.questionsReviewId);
  } finally {
    await demo.stop();
  }
});

test("the sealed demo keeps answered threads for changed and dropped Ask questions", { timeout: 60_000 }, async (t) => {
  const demo = await startTestDemo(t, async (context) => {
    const reviewer = await demoTestReviewer(context);
    const askReviewId = await seedAskReview(context, reviewer);
    const review = `/api/v1/reviews/${askReviewId}`;
    assert.equal((await reviewer("GET", review)).kind, "ask");
    const first = await reviewer("GET", `${review}/revisions/1`) as RevisionView;
    const second = await reviewer("GET", `${review}/revisions/2`) as RevisionView;
    const common = ["export-next", "export-format", "export-columns", "export-name"];
    assert.deepEqual(first.questionSet?.questions.map(({ id }) => id), [...common, "export-nightly", "export-limit"]);
    assert.deepEqual(second.questionSet?.questions.map(({ id }) => id), [...common, "export-limit", "export-notify"]);
    assert.equal(first.questionSet?.questions[0]?.context?.length, 2);
    assert.equal(second.questionSet?.questions[0]?.context?.length, 6);
    for (const [id, choice, note, reply] of [
      ["export-nightly", "no", "", "Noted; the export stays manual for now."],
      ["export-limit", "small", "Start small; we can raise it later.", "Set the first limit to 1,000 rows."],
    ] as const) {
      const thread = second.threads.find(({ target }) => target.kind === "question" && target.questionId === id);
      assert(thread, `Missing ${id} thread`);
      assert.equal(thread.createdOn, 1);
      if (id === "export-limit") assert.equal(thread.questionChanged, true);
      const [answer, agent] = thread.comments;
      assert.equal(answer?.author, "user");
      assert.equal(answer.sent, true);
      assert.equal(answer.sentOn, 1);
      assert.deepEqual(answer.answer?.choices.map(({ id }) => id), [choice]);
      assert.equal(answer.body, note);
      assert.equal(agent?.author, "agent");
      assert.equal(agent.outcome, "explained");
      assert.equal(agent.body, reply);
    }
    await seedPicks(context, reviewer, askReviewId);
    const seeded = await reviewer("GET", `${review}/revisions/2`) as RevisionView;
    const picks = seeded.threads.flatMap(({ comments }) => comments.filter(({ pick }) => pick));
    assert.equal(picks.length, 8);
    assert.equal(new Set(picks.map(({ contributor }) => contributor?.label)).size, 3);
    assert.deepEqual(seeded.questionSet, second.questionSet);
    return { reviewId: askReviewId, askReviewId };
  });
  try {
    assert.equal(demo.askReviewId, demo.reviewId);
  } finally {
    await demo.stop();
  }
});

test("the demo refuses unsafe ports, rebuilds and stops", { timeout: 120_000 }, async (t) => {
  const tmpDir = realpathSync(tmpdir());
  const top = mkdtempSync(join(tmpDir, "recense-demo-test-"));
  let lastPhase = "setup";
  let run: ReturnType<typeof forkController> | undefined;
  function phase(name: string) {
    lastPhase = name;
    t.diagnostic(name);
  }
  const watchdog = demoWatchdog(150_000, () => ({ phase: lastPhase, child: run?.child }));
  try {
    const wt = join(top, ".wt");
    const cliDist = join(top, "apps", "recense", "dist");
    const web = join(top, "apps", "web", "dist");
    mkdirSync(wt);
    writeFileSync(join(top, ".git"), "gitdir: synthetic");
    const stateFile = join(wt, "ui-demo.json");
    const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
    await assert.rejects(startDemo(top, undefined, 3636), /3636 is reserved/);

    const listener = await listen();
    const { port } = listener;
    try {
      await assert.rejects(startDemo(top, undefined, port), /Run pnpm build first/);
      phase("refusals done");
      await buildDemo(top);
      phase("CLI bundled");
      mkdirSync(join(web, ".vite"));
      writeFileSync(join(web, ".vite", "manifest.json"), "{}");
      mkdirSync(join(cliDist, "web"));
      writeFileSync(join(cliDist, "web", "stale.txt"), "stale");
      // Two starts contend after the first clears a stale record and before it can claim its own.
      writeFileSync(stateFile, JSON.stringify({
        phase: "starting", pid: process.pid, started: "previous start", port,
      }));
      await Promise.all([
        assert.rejects(startDemo(top, undefined, port), /already has a live UI demo/),
        assert.rejects(startDemo(top, undefined, port), /already accepts connections/),
      ]);
      assert(!existsSync(stateFile));
      phase("port-in-use refused");
    } finally {
      await listener.close();
    }

    run = forkController(top, port);
    try {
      const [demo] = await run.ready;
      phase("round published");
      assert.deepEqual(itemTags(demo.root, demo.reviewId), []);
      const indexHash = async () => {
        const response = await fetch(demo.origin, {
          redirect: "error", signal: AbortSignal.timeout(3000),
        });
        assert.equal(response.status, 200);
        return createHash("sha256").update(Buffer.from(await response.arrayBuffer())).digest("hex");
      };
      const sourceHash = () =>
        createHash("sha256").update(readFileSync(join(web, "index.html"))).digest("hex");
      assert.equal(statSync(stateFile).mode & 0o777, 0o600);
      assert.equal(state().phase, "running");
      assert.equal(state().reviewId, demo.reviewId);
      assert(!existsSync(join(demo.root, "app", "web", ".vite")));
      assert(!existsSync(join(demo.root, "app", "web", "stale.txt")));
      await assert.rejects(startDemo(top, undefined, port), /already has a live UI demo/);
      // Even a live controller must own the sealed server on its port.
      const saved = readFileSync(stateFile);
      writeFileSync(stateFile, JSON.stringify({
        ...state(), pid: process.pid, started: processStarted(process.pid),
      }));
      const kill = process.kill.bind(process);
      const signals = t.mock.method(process, "kill", (pid: number, signal?: NodeJS.Signals | 0) => {
        assert.equal(signal, 0);
        return kill(pid, signal);
      });
      try {
        await assert.rejects(stop(top, port), /no longer owns this server/);
        assert.equal(state().pid, process.pid);
      } finally {
        signals.mock.restore();
        writeFileSync(stateFile, saved);
      }
      const oldHash = await indexHash();
      assert.equal(oldHash, sourceHash());
      const oldBuild = state().build;
      const staging = join(demo.root, "rebuild");
      const owner = join(staging, "owner");
      const readOwner = () => JSON.parse(readFileSync(owner, "utf8"));
      mkdirSync(staging, { mode: 0o700 });
      writeFileSync(owner, String(process.pid));
      const unexpected = () => assert.fail("live lock allowed another build");
      await assert.rejects(rebuild(top, unexpected, port), {
        message: `Another rebuild is running (pid ${process.pid})`,
      });
      assert.equal(readFileSync(owner, "utf8"), String(process.pid));
      for (const invalid of ["not a pid", "0", undefined]) {
        if (invalid !== undefined) writeFileSync(owner, invalid);
        writeFileSync(join(staging, "incomplete"), "stale");
        await assert.rejects(rebuild(top, () => {
          assert.deepEqual(readOwner(), { pid: process.pid });
          assert(!existsSync(join(staging, "incomplete")));
          throw new Error("injected build failure");
        }, port), /injected build failure/);
        assert(!existsSync(staging));
        mkdirSync(staging, { mode: 0o700 });
      }
      const dead = spawnSync(process.execPath, ["-e", ""]);
      assert.equal(dead.status, 0);
      assert.equal(processStarted(dead.pid), undefined);
      const sleeper = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
      const slept = once(sleeper, "exit");
      try {
        assert(sleeper.pid);
        const record = { pid: dead.pid, group: sleeper.pid };
        writeFileSync(owner, JSON.stringify(record));
        await assert.rejects(rebuild(top, unexpected, port), {
          message: `A previous rebuild's web build (process group ${sleeper.pid}) is still running`,
        });
        assert.deepEqual(readOwner(), record);
      } finally {
        sleeper.kill("SIGKILL");
        await slept;
      }
      const origin = await rebuild(top, async () => {
        assert.deepEqual(readOwner(), { pid: process.pid });
        writeWeb(web, "second");
        assert.equal(await indexHash(), oldHash, "checkout builds cannot change the served copy");
        const interrupted = randomUUID();
        writeWeb(join(staging, "web"), "interrupted");
        writeFileSync(join(staging, "request"), interrupted, { mode: 0o600 });
        renameSync(join(staging, "request"), join(staging, "ready"));
        const deadline = Date.now() + 45_000;
        while (state().result?.request !== interrupted) {
          assert(Date.now() < deadline, "the interrupted request was never acknowledged");
          await delay(100);
        }
        assert.equal(state().result.error, undefined);
      }, port);
      assert(!existsSync(staging));
      assert.equal(origin, demo.origin);
      assert.equal(await indexHash(), sourceHash());
      assert.notEqual(sourceHash(), oldHash);
      assert.equal(state().build, oldBuild + 2);
      assert.equal(state().reviewId, demo.reviewId);
      assert(!existsSync(join(demo.root, "app", "web", ".vite")));
      phase("rebuilt");
      const interrupts = [["SIGHUP", 129], ["SIGINT", 130], ["SIGTERM", 143]] as const;
      for (const [signal, status] of interrupts) {
        const module = new URL("./ui-demo.ts", import.meta.url).href;
        const script = `
          const { rebuild } = await import(process.argv[1]);
          await rebuild(process.argv[2], async (_, signal) => {
            const timer = setInterval(() => {}, 1000);
            signal.addEventListener("abort", () => clearInterval(timer));
            process.send("building");
            await new Promise(() => {});
          }, Number(process.argv[3]));
        `;
        const writer = spawn(process.execPath, [
          "--input-type=module", "-e", script, module, top, String(port),
        ], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
        const ended = once(writer, "exit");
        try {
          const [message] = await Promise.race([once(writer, "message"), ended]);
          assert.equal(message, "building");
          assert.deepEqual(readOwner(), { pid: writer.pid });
          writer.kill(signal);
          assert.deepEqual(await ended, [status, null]);
          assert(!existsSync(staging));
        } finally {
          if (writer.exitCode === null && writer.signalCode === null) writer.kill("SIGKILL");
          await ended;
        }
      }
      await stop(top, port);
      assert.deepEqual(await run.exited, [130, null]);
      assert(!existsSync(demo.root));
      assert(!existsSync(stateFile));
      phase("stopped");
      run = forkController(top, port);
      const [next] = await run.ready;
      const replacement = { phase: "starting", pid: run.child.pid, started: "other start", port };
      writeFileSync(stateFile, JSON.stringify(replacement));
      run.child.disconnect();
      assert.deepEqual(await run.exited, [130, null]);
      assert(!existsSync(next.root));
      assert.deepEqual(state(), replacement);
      await stop(top, port);
      assert(!existsSync(stateFile));
      phase("disconnected");

      run = forkController(top, port, "hold");
      const [starting] = await run.ready;
      assert.equal(state().phase, "starting");
      assert.equal(state().root, starting.root);
      assert.equal(state().pid, run.child.pid);
      assert.equal(readFileSync(join(starting.root, "worktree"), "utf8"), realpathSync(top));
      await assert.rejects(startDemo(top, undefined, port), /already has a live UI demo/);
      await stop(top, port);
      assert.deepEqual(await run.exited, [130, null]);
      assert(!existsSync(starting.root));
      assert(!existsSync(stateFile));
      assert(!existsSync(`${stateFile}.stop`));
      phase("stopped during start");

      run = forkController(top, port);
      const [orphan] = await run.ready;
      const serverFile = join(orphan.root, "recense", "server.json");
      const { pid } = JSON.parse(readFileSync(serverFile, "utf8"));
      assert(run.child.kill("SIGKILL"));
      assert.deepEqual(await run.exited, [null, "SIGKILL"]);
      try {
        await stop(top, port);
        assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
        assert(!existsSync(orphan.root));
        assert(!existsSync(stateFile));
      } finally {
        const args = spawnSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], {
          encoding: "utf8", env: { PATH: "/usr/bin:/bin" },
        });
        if (args.stdout?.includes(join(orphan.root, "app", "recense.mjs")))
          process.kill(pid, "SIGKILL");
        rmSync(orphan.root, { recursive: true, force: true });
      }
      phase("cleaned up after hard exit");
    } finally {
      const { child, exited } = run;
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      await exited;
    }
  } finally {
    clearTimeout(watchdog);
    rmSync(top, { recursive: true, force: true });
  }
});
