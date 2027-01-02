export const KINDS = [
  "bug",
  "defect",
  "test",
  "docs",
  "ux",
  "performance",
  "react-perf",
  "react-style",
  "architecture",
  "security",
  "follow-up",
  "retro",
] as const;
export const STATES = ["open", "claimed", "fixed", "filed", "dismissed", "stale"] as const;
export const PRIORITIES = ["P0", "P1", "P2"] as const;

type NoteKind = "follow-up" | "retro";
type Place = { path: string; line: number };
type UnplacedNote = { kind: NoteKind; path?: never; line?: never };

interface Fields {
  title: string;
  detail: string;
  kind: (typeof KINDS)[number];
  rule?: string;
  severity: "high" | "medium" | "low";
  size: "small" | "large";
  source: { kind: "review"; branch: string; round: string };
}

export type FindingInput = Fields & (Place | UnplacedNote);

export type AnchoredInput = Fields & ((Place & { anchor: string }) | (UnplacedNote & { anchor?: never }));

export type Finding = AnchoredInput & {
  version: 1;
  id: string;
  fingerprint: string;
  commit: string;
  state: (typeof STATES)[number];
  createdAt: string;
  postponedAt?: string;
  approval?: { priority: (typeof PRIORITIES)[number]; at: string };
  claim?: { branch: string; worktree: string; at: string };
  resolution?: { at: string; commit?: string; issue?: number; reason?: string };
  sightings?: { at: string; branch?: string }[];
};

export type CodeFinding = Finding & { kind: Exclude<Fields["kind"], NoteKind> };

export function isNoteKind(kind: Fields["kind"]): kind is NoteKind {
  return kind === "follow-up" || kind === "retro";
}

export function isCodeFinding(finding: Finding): finding is CodeFinding {
  return !isNoteKind(finding.kind);
}
