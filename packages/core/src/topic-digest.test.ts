import type { TopicMeta } from "@recense/contract";
import { expect, test } from "vitest";
import { topicDigest } from "./topic-digest.ts";

const topic = { slug: "one", title: "First", summary: "Two files" };
const a = "a".repeat(64);
const b = "b".repeat(64);
const c = "c".repeat(64);

test("topic marks follow source Markdown and ignore path order and duplicates", async () => {
  const content = { why: "```ts\nlet value = 1;\n```" };
  const digest = await topicDigest(topic, content, [], ["b", "a"]);
  expect(digest).toMatch(/^[a-f0-9]{64}$/);
  expect(await topicDigest(topic, content, [], ["a", "b", "a"])).toBe(digest);
  expect(await topicDigest(topic, content, [], ["a"])).not.toBe(digest);
  expect(topicDigest.length).toBe(4);
});

test.each([
  ["word", { why: "Read this" }, { why: "Read that" }],
  ["link target", { why: "See", body: "[Read](one.md)" }, { why: "See", body: "[Read](two.md)" }],
  ["image path", { why: "See", example: "![Read](one.png)" }, { why: "See", example: "![Read](two.png)" }],
  ["empty example", { why: "See" }, { why: "See", example: "" }],
] as const)("a changed %s changes the digest", async (_, before, after) => {
  expect(await topicDigest(topic, before, [], [])).not.toBe(await topicDigest(topic, after, [], []));
});

test("pins only affect the digest of topics that name their image", async () => {
  const why = "![Shot](a.png)";
  const media = [
    ["a.png", a],
    ["b.png", b],
  ] as const;
  const original = await topicDigest(topic, { why }, media, []);
  expect(original).toBe("e44e43f43fd9f6163109ef41dff10c9daa875ab84687161092ae96427d51d003");
  const digest = (path: string, x: number) => {
    const mediaPins = new Map([[path, [{ x, y: 1, note: "Save" }]]]);
    return topicDigest(topic, { why, mediaPins }, media, []);
  };
  expect(await digest("b.png", 1)).toBe(original);
  const pinned = await digest("a.png", 1);
  expect(pinned).not.toBe(original);
  expect(await digest("a.png", 2)).not.toBe(pinned);
});

test("a changed image behind a path the topic names changes the digest; other images do not", async () => {
  const content = { why: "![First](a.png)", body: "![Next](b.png)" };
  const digest = await topicDigest(topic, content, [["a.png", a]], []);
  expect(await topicDigest(topic, content, [["a.png", c]], [])).not.toBe(digest);
  expect(
    await topicDigest(
      topic,
      content,
      [
        ["a.png", a],
        ["b.png", b],
      ],
      [],
    ),
  ).not.toBe(digest);
  expect(
    await topicDigest(
      topic,
      content,
      [
        ["a.png", a],
        ["other.png", c],
      ],
      [],
    ),
  ).toBe(digest);
  expect(
    await topicDigest(
      topic,
      content,
      [
        ["a.png", a],
        ["other.png", b],
      ],
      [],
    ),
  ).toBe(digest);
});

test("topic images contribute in path order, whatever order the media arrive in", async () => {
  const content = { why: "![First](a.png) ![Next](b.png)" };
  const forward = await topicDigest(
    topic,
    content,
    [
      ["a.png", a],
      ["b.png", b],
    ],
    [],
  );
  expect(
    await topicDigest(
      topic,
      content,
      [
        ["b.png", b],
        ["a.png", a],
      ],
      [],
    ),
  ).toBe(forward);
  expect(
    await topicDigest(
      topic,
      content,
      [
        ["a.png", b],
        ["b.png", a],
      ],
      [],
    ),
  ).not.toBe(forward);
});

const header = {
  ...topic,
  importance: 2,
  attention: "review",
  door: "two-way",
  blastRadius: { scope: "app", note: "One service" },
} satisfies TopicMeta;
test.each([
  ["title", { title: "New" }],
  ["summary", { summary: "New" }],
  ["attention", { attention: "skim" }],
  ["door", { door: "one-way" }],
  ["blast radius scope", { blastRadius: { ...header.blastRadius, scope: "cli" } }],
  ["blast radius note", { blastRadius: { ...header.blastRadius, note: "Two services" } }],
] as const)("a changed %s changes the digest for declared topics and Other changes", async (_, change) => {
  for (const slug of [topic.slug, "other"]) {
    const original = { ...header, slug };
    expect(await topicDigest({ ...original, ...change }, undefined, [], [])).not.toBe(
      await topicDigest(original, undefined, [], []),
    );
  }
});

test("importance only orders topics", async () => {
  const reordered = { ...header, importance: 1 };
  expect(await topicDigest(reordered, undefined, [], [])).toBe(await topicDigest(header, undefined, [], []));
});

test("Other changes covers its paths and ignores writeup content and media", async () => {
  const other = { ...topic, slug: "other" };
  const digest = await topicDigest(other, undefined, [], ["a", "b"]);
  expect(await topicDigest(other, { why: "x.png" }, [["x.png", a]], ["b", "a", "b"])).toBe(digest);
  expect(await topicDigest(other, undefined, [], ["a"])).not.toBe(digest);
});
