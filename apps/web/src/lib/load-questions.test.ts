import { expect, test, vi } from "vitest";
import { loadQuestions } from "./load-questions.ts";

test("a failed Questions import is released so the next load imports again", async () => {
  vi.doMock("../components/questions/Questions.tsx", () => {
    throw new Error("Synthetic outage");
  });
  try {
    await expect(loadQuestions()).rejects.toThrow();
  } finally {
    vi.doUnmock("../components/questions/Questions.tsx");
  }
  await expect(loadQuestions()).resolves.toMatchObject({ default: expect.any(Function) });
});
