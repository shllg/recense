import { OTHER_TOPIC, type TopicMeta } from "@recense/contract";

/** A writeup image: the declared asset path and the SHA-256 of its bytes. */
export type TopicMedia = readonly [path: string, sha: string];

/** A topic's writeup text; every field may be absent. */
export type TopicContent = { why?: string; example?: string; body?: string };

/** Media whose path occurs in the topic's own Markdown, sorted by path. */
function topicMedia(content: TopicContent | undefined, media: readonly TopicMedia[]): TopicMedia[] {
  const texts = [content?.why, content?.example, content?.body].filter((text): text is string => !!text);
  return media
    .filter(([path]) => path !== "" && texts.some((text) => text.includes(path)))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

export async function topicDigest(
  topic: Omit<TopicMeta, "importance">,
  content: TopicContent | undefined,
  media: readonly TopicMedia[],
  paths: readonly string[],
): Promise<string> {
  const input = JSON.stringify([
    1,
    topic.title,
    topic.summary,
    topic.attention ?? null,
    topic.door ?? null,
    topic.blastRadius ? [topic.blastRadius.scope, topic.blastRadius.note] : null,
    topic.slug === OTHER_TOPIC.slug
      ? null
      : [content?.why ?? null, content?.example ?? null, content?.body ?? null, topicMedia(content, media)],
    [...new Set(paths)].sort(),
  ]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
