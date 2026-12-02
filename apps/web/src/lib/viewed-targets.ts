import type { RevisionView, ViewedRequest } from "@recense/contract";
import { diffGroups } from "./diff-groups.ts";

export function viewedTargets(view: RevisionView, body: ViewedRequest) {
  const paths = new Set(body.paths);
  const topics = new Set(body.topics);
  if (topics.size || (!body.viewed && view.viewedTopics.length)) {
    const marked = new Set(view.viewedTopics.map(({ slug }) => slug));
    for (const [slug, group] of diffGroups(view)) {
      if (topics.has(slug)) {
        for (const file of group.files) paths.add(file.path);
      } else if (!body.viewed && marked.has(slug) && group.files.some((file) => paths.has(file.path))) {
        topics.add(slug);
      }
    }
  }
  return { paths, topics };
}
