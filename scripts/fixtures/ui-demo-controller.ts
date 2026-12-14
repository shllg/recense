// The demo owns its signal handlers. Run the test round in a child so stop can wait for its exit.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  assertSealedPaths, canonicalPath, currentProtectedStateDirs,
} from "../screenshots/safety.ts";
import { seedAgentTags, startDemo } from "../ui-demo.ts";

async function pairedReviewer({ sealed, entry, sealedRoot, env, server }: Parameters<typeof seedAgentTags>[0]) {
  const { origin } = server;
  const link = await sealed.pairingLink(entry, sealedRoot, env, origin);
  const headers = { Origin: origin, "Content-Type": "application/json" };
  const request = async (method: string, path: string, body?: unknown, cookie?: string) => {
    if (!path.startsWith("/api/v1/")) throw new Error("Expected a sealed API path");
    const response = await fetch(origin + path, {
      method, headers: cookie ? { ...headers, Cookie: cookie } : headers,
      body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`The sealed reviewer ${method} request returned ${response.status}`);
    return response;
  };
  const session = await request("POST", "/api/v1/session", { secret: new URL(link).hash.slice(1) });
  const cookie = session.headers.getSetCookie().find((line) => line.startsWith("recense_session="))?.split(";")[0];
  if (!cookie) throw new Error("The sealed pairing response is missing its session cookie");
  return async (method: string, path: string, body?: unknown): Promise<Record<string, unknown>> => {
    const response = await request(method, path, body, cookie);
    return response.status === 204 ? {} : await response.json();
  };
}

const [top, port, mode] = process.argv.slice(2);
// Use the demo's SIGINT cleanup even if the parent disappears during startup.
process.once("disconnect", () => process.kill(process.pid, "SIGINT"));
if (!process.connected) process.exit(0);
let tagList: Record<string, unknown> | undefined;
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
  return { reviewId };
}, Number(port));
process.send?.({ root: demo.root, reviewId: demo.reviewId, origin: demo.origin, ...demo.agentTags, tagList });
