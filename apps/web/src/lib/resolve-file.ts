import type { FileView } from "@recense/contract";

export type FileLocation = { kind: string; path?: string; side?: string };
export function resolveFile(files: FileView[], target: FileLocation) {
  const matches = files.filter((file) => {
    if (file.role !== "diff") return false;
    if (target.kind === "file") return target.path === file.path;
    if (target.kind !== "lines") return false;
    return target.side === "old"
      ? file.hasOld && file.status !== "added" && target.path === (file.oldPath ?? file.path)
      : target.side === "new" && file.hasNew && target.path === file.path;
  });
  return matches.length === 1 ? matches[0] : undefined;
}
