import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { expect, test, vi } from "vitest";
import { run } from "../../main.ts";
import { createMcpServer } from "../../mcp/server.ts";
import { directFixture } from "../direct-test-support.ts";
import { commandFixture } from "../test-support.ts";

test("mcp rejects options before starting the protocol", async () => {
  const f = await commandFixture();
  expect(await run(["mcp", "extra"], f.io)).toBe(2);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toHaveLength(1);
  expect(f.fetcher).not.toHaveBeenCalled();
});

test.each(["flush", "EPIPE"])("stdio MCP waits for %s without mixing diagnostics into stdout", async (write) => {
  const f = await commandFixture();
  let transport!: StdioServerTransport;
  vi.spyOn(StdioServerTransport.prototype, "start").mockImplementation(async function (this: StdioServerTransport) {
    transport = this;
  });
  const reviewId = randomUUID();
  const result = { kind: "approve", reviewId, deliveryId: randomUUID(), revision: 1 };
  const started = Promise.withResolvers<void>();
  const flush = Promise.withResolvers<void>();
  const completed = Promise.withResolvers<void>();
  let confirms = 0;
  f.setResponse(async (url) => {
    if (String(url).endsWith("/confirm")) {
      confirms++;
      completed.resolve();
      return new Response(null, { status: 204 });
    }
    return Response.json(result);
  });
  f.io.stdoutAsync = async (line) => {
    f.stdout.push(line);
    started.resolve();
    await flush.promise;
    if (write === "EPIPE") throw new Error("untrusted");
  };
  f.io.stderr = (line) => {
    f.stderr.push(line);
    completed.resolve();
  };
  expect(await run(["mcp"], f.io)).toBe(0);
  expect(f.fetcher).not.toHaveBeenCalled();
  try {
    transport.onmessage?.({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_feedback", arguments: { reviewId } },
    });
    await started.promise;
    expect(confirms).toBe(0);
    expect(f.stdout).toHaveLength(1);
    expect(JSON.parse(f.stdout[0] ?? "")).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: { structuredContent: result },
    });
    flush.resolve();
    await completed.promise;
    expect(confirms).toBe(write === "flush" ? 1 : 0);
    expect(f.stderr).toEqual(write === "flush" ? [] : ["recense: MCP transport failed.\n"]);
  } finally {
    await transport.close();
  }
});

test("MCP lists this machine's items without diffs and applies explicit tag changes", async () => {
  const f = await commandFixture(["agent-tags"]);
  const id = randomUUID();
  const tags = [{ name: "Later", addedBy: ["reviewer", "agent"] }];
  const item = {
    id,
    title: "Synthetic",
    branch: null,
    newest: null,
    approved: null,
    state: "open",
    tags,
    updatedAt: new Date().toISOString(),
    url: `http://127.0.0.1:3636/r/${id}`,
  };
  const requests: string[] = [];
  f.setResponse(async (url, init) => {
    const path = new URL(url);
    requests.push(path.pathname);
    if (init?.method === "PATCH") {
      expect(path.pathname).toBe(`/api/v1/agent/reviews/${id}/tags`);
      expect(JSON.parse(String(init.body))).toEqual({ add: ["Later"], remove: [] });
      return Response.json({ tags });
    }
    expect(Object.fromEntries(path.searchParams)).toEqual({ tag: "Later", diff: "0" });
    return Response.json({ items: [item] });
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "synthetic", version: "1.0.0" });
  await createMcpServer(f.dir, f.io.stderr).connect(b);
  await client.connect(a);
  try {
    const changed = await client.callTool({ name: "update_item_tags", arguments: { id, add: [" Later "] } });
    expect(changed.structuredContent).toEqual({ tags });
    expect(changed.content).toEqual([{ type: "text", text: JSON.stringify({ tags }) }]);
    const list = await client.callTool({ name: "list_items", arguments: { tag: " Later " } });
    expect(list.structuredContent).toMatchObject({ items: [item] });
    for (const args of [{ id }, { id, add: ["A"], remove: ["a"] }, { id, add: ["A"], addedBy: "reviewer" }]) {
      expect((await client.callTool({ name: "update_item_tags", arguments: args })).isError).toBe(true);
    }
    expect(requests).toEqual([`/api/v1/agent/reviews/${id}/tags`, "/api/v1/agent/reviews"]);
  } finally {
    await client.close();
  }
});

test("MCP update_item_tags on a moved local copy returns the hub and next step as a tool error", async () => {
  const f = await directFixture();
  const { reviewId } = await f.publishMoved();
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "synthetic", version: "1.0.0" });
  await createMcpServer(f.stateDir, f.output().io.stderr).connect(b);
  await client.connect(a);
  f.cleanup.push(() => client.close());
  const result = await client.callTool({ name: "update_item_tags", arguments: { id: reviewId, add: ["Evening"] } });
  expect(result).toEqual({
    isError: true,
    content: [{ type: "text", text: "recense: This review moved to https://hub.example. Attach again.\n" }],
  });
});
