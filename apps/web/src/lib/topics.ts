import type { TopicMeta } from "@recense/contract";
import { rankedTopics } from "../../../../packages/core/src/writeup-order.ts";

export { rankedTopics };

export function topicLabel(slug: string, topics: TopicMeta[]): string {
  const topic = topics.find((topic) => topic.slug === slug);
  const rank = rankedTopics(topics).find((entry) => entry.topic.slug === slug)?.rank;
  return `Topic${rank ? ` ${String(rank).padStart(2, "0")}` : ""} · ${topic?.title ?? slug}`;
}
