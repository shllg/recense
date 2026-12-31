import { NEEDS_YOU_PATH, type NeedsYouKind, type Target, type TopicMeta } from "@recense/contract";
import { FileCode, FileText, ListTree, MessageCircleQuestion, MessageSquare, TextSelect } from "lucide-react";
import { plural } from "../../lib/count.ts";
import { needsYouLabels } from "../../lib/needs-you.ts";
import { topicLabel } from "../../lib/topics.ts";
import { topicSlugFromBlockId, writeupSectionName } from "../../lib/writeup-sections.ts";
export type DiffTarget = Extract<Target, { kind: "lines" | "file" | "topic" }>;
export function isDiffTarget(target: Target): target is DiffTarget {
  return target.kind === "lines" || target.kind === "file" || target.kind === "topic";
}
export function targetLabel(target: Target, topics: TopicMeta[] = [], rowKind?: NeedsYouKind) {
  switch (target.kind) {
    case "writeup-span": {
      const slug = topicSlugFromBlockId(target.blockId);
      const topic = topics.find((topic) => topic.slug === slug);
      const section = topic?.title ?? writeupSectionName(target.blockId.substring(0, target.blockId.indexOf("-")));
      return { label: section ? `Writeup · ${section}` : "Writeup", icon: TextSelect };
    }
    case "doc-span":
    case "html-span":
      return { label: target.path, icon: TextSelect };
    case "source-lines":
    case "lines":
      return {
        label: `${target.path} · ${plural(target.end - target.start + 1, "line")} ${target.start === target.end ? target.start : `${target.start}–${target.end}`}${target.kind === "source-lines" ? " (source)" : target.side === "old" ? " (old)" : ""}`,
        icon: FileCode,
      };
    case "file":
      return { label: target.path, icon: FileText };
    case "pdf-page":
      return { label: `${target.path} · page ${target.page}`, icon: FileText };
    case "topic":
      return { label: topicLabel(target.slug, topics), icon: ListTree };
    case "question":
      if (target.path === NEEDS_YOU_PATH)
        return { label: rowKind ? `Needs you · ${needsYouLabels[rowKind]}` : "Needs you", icon: MessageCircleQuestion };
      return { label: `Question · ${target.questionId}`, icon: MessageCircleQuestion };
    case "review":
      return { label: "Whole review", icon: MessageSquare };
  }
}
