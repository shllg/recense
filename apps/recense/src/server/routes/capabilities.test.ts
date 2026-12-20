import { Capabilities, PDF_PAGE_FEATURE } from "@recense/contract";
import { Hono } from "hono";
import { expect, test } from "vitest";
import type { AppEnv } from "../auth/principal.ts";
import { capabilitiesRoutes } from "./capabilities.ts";

test("capabilities advertise PDF page comments to clients taking feedback", async () => {
  const app = new Hono<AppEnv>();
  capabilitiesRoutes(app, Buffer.alloc(32).toString("base64url"));
  const response = await app.request("/api/v1/capabilities");
  expect(response.status).toBe(200);
  expect(Capabilities.parse(await response.json()).features).toContain(PDF_PAGE_FEATURE);
});
