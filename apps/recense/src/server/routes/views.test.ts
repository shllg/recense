import { BUILT_IN_VIEWS, ItemViewList } from "@recense/contract";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createToken } from "../auth/tokens.ts";
import { error, mailboxFixture } from "../mailbox/test-support.ts";

let f: Awaited<ReturnType<typeof mailboxFixture>>;
beforeEach(async () => {
  f = await mailboxFixture();
});
afterEach(async () => {
  await f.cleanup();
});

test("a reviewer reads the built-in views in display order", async () => {
  const response = await f.request("/views", "GET");
  expect(response.status).toBe(200);
  expect(ItemViewList.parse(await response.json()).views).toEqual(BUILT_IN_VIEWS);
});

test("agent and admin bearers get 403 and a request without credentials gets 401", async () => {
  const { baseUrl } = f.deps.config;
  const url = `${baseUrl}/api/v1/views`;
  const host = new URL(baseUrl).host;
  const admin = await createToken(f.db, f.ownerId, "admin");
  for (const response of [
    await f.request("/views", "GET", undefined, "agent"),
    await f.app.request(url, { headers: { Host: host, Authorization: `Bearer ${admin.secret}` } }),
  ]) {
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: { code: "forbidden", message: expect.any(String) } });
  }
  await error(await f.app.request(url, { headers: { Host: host } }), 401, "unauthorized");
});
