// The demo owns its signal handlers. Run the test round in a child so stop can wait for its exit.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { type IncomingMessage, request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  assertSealedPaths, canonicalPath, currentProtectedStateDirs, sealedOrigin,
} from "../screenshots/safety.ts";
import { seedAgentTags, seedIssueReview, startDemo } from "../ui-demo.ts";

async function pairedReviewer({ sealed, entry, sealedRoot, env, server }: Parameters<typeof seedAgentTags>[0]) {
  const { origin } = server;
  const port = Number(origin.slice(origin.lastIndexOf(":") + 1));
  if (port !== server.port || origin !== sealedOrigin(port)) throw new Error("Expected the sealed server origin");
  const link = await sealed.pairingLink(entry, sealedRoot, env, origin);
  const headers = { Origin: origin, "Content-Type": "application/json" };
  const send = async (method: string, path: string, body?: unknown, cookie?: string) => {
    if (!path.startsWith("/api/v1/")) throw new Error("Expected a sealed API path");
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = request({
        host: "127.0.0.1", port, method, path, agent: false, timeout: 10_000,
        headers: cookie ? { ...headers, Cookie: cookie } : headers,
      }, resolve);
      req.once("timeout", () => req.destroy(new Error("The sealed reviewer request timed out")));
      req.once("error", () => reject(new Error("The sealed reviewer request failed")));
      req.end(JSON.stringify(body));
    });
    const status = response.statusCode ?? 0;
    if (status < 200 || status >= 300) {
      response.destroy();
      throw new Error(`The sealed reviewer ${method} request returned ${status}`);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > 1024 * 1024) throw new Error("The sealed reviewer response exceeded 1 MiB");
      chunks.push(chunk);
    }
    try {
      const data = status === 204 ? {} : JSON.parse(Buffer.concat(chunks).toString("utf8"));
      return { data, cookies: response.headers["set-cookie"] };
    } catch {
      throw new Error("The sealed reviewer response contained invalid JSON");
    }
  };
  const session = await send("POST", "/api/v1/session", { secret: new URL(link).hash.slice(1) });
  const cookie = session.cookies?.find((line) => line.startsWith("recense_session="))?.split(";")[0];
  if (!cookie) throw new Error("The sealed pairing response is missing its session cookie");
  return async (method: string, path: string, body?: unknown): Promise<Record<string, unknown>> => {
    return (await send(method, path, body, cookie)).data;
  };
}

const [top, port, mode] = process.argv.slice(2);
// Use the demo's SIGINT cleanup even if the parent disappears during startup.
process.once("disconnect", () => process.kill(process.pid, "SIGINT"));
if (!process.connected) process.exit(0);
let tagList: Record<string, unknown> | undefined;
let issueView: Record<string, unknown> | undefined;
if (top === undefined) throw new Error("Missing worktree path");
const demo = await startDemo(top, async (context) => {
  const { sealed, sealedRoot, env, server } = context;
  const tmpDir = realpathSync(tmpdir());
  assert.equal(dirname(sealedRoot), tmpDir);
  assert.equal(env.RECENSE_HOME, join(sealedRoot, "recense"));
  assertSealedPaths({
    root: sealedRoot, tmpDir, recenseHome: env.RECENSE_HOME,
    realStateDirs: currentProtectedStateDirs(),
  }, canonicalPath);
  if (mode === "hold") {
    process.send?.({ root: sealedRoot });
    await once(process, "message");
  }
  const repo = join(sealedRoot, "example");
  mkdirSync(repo);
  sealed.git(repo, env, "init", "-q");
  writeFileSync(join(repo, "plan.md"), "# Example plan\n");
  sealed.git(repo, env, "add", "plan.md");
  sealed.git(repo, env, "commit", "-qm", "add plan");
  const published = await server.cli(["publish", "plan.md", "--json"], repo);
  const { reviewId } = JSON.parse(published);
  assert.equal(typeof reviewId, "string");
  if (mode === "agent-tags") {
    const reviewer = await pairedReviewer(context);
    const agentTags = await seedAgentTags(context, reviewer);
    tagList = await reviewer("GET", "/api/v1/tags");
    return { reviewId, agentTags };
  }
  if (mode === "issue-cards") {
    const reviewer = await pairedReviewer(context);
    const issueReviewId = await seedIssueReview(context, reviewer);
    const { repoUrl, issueRefs, docs, threads } = await reviewer("GET", `/api/v1/reviews/${issueReviewId}/revisions/1`);
    issueView = { repoUrl, issueRefs, docs, threads };
    return { reviewId, issueReviewId };
  }
  return { reviewId };
}, Number(port));
process.send?.({
  root: demo.root, reviewId: demo.reviewId, origin: demo.origin, ...demo.agentTags, tagList,
  issueReviewId: demo.issueReviewId, issueView,
});
