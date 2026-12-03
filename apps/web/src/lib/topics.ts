import { OTHER_TOPIC, type TopicMeta } from "@recense/contract";

// The revision is already in review order; Other never consumes a rank.
export function rankedTopics(topics: TopicMeta[]) {
  return topics.filter((topic) => topic.slug !== OTHER_TOPIC.slug).map((topic, index) => ({ topic, rank: index + 1 }));
}

export function topicLabel(slug: string, topics: TopicMeta[]): string {
  const topic = topics.find((topic) => topic.slug === slug);
  const rank = rankedTopics(topics).find((entry) => entry.topic.slug === slug)?.rank;
  return `Topic${rank ? ` ${String(rank).padStart(2, "0")}` : ""} · ${topic?.title ?? slug}`;
}
