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
] as const;
export const STATES = ["open", "claimed", "fixed", "dismissed", "stale"] as const;
export const PRIORITIES = ["P0", "P1", "P2"] as const;

export interface FindingInput {
  title: string;
  detail: string;
  path: string;
  line: number;
  kind: (typeof KINDS)[number];
  rule?: string;
  severity: "high" | "medium" | "low";
  size: "small" | "large";
  source: { kind: "review"; branch: string; round: string } | { kind: "groom"; pass: string };
}

export interface Finding extends FindingInput {
  version: 1;
  id: string;
  fingerprint: string;
  commit: string;
  anchor: string;
  state: (typeof STATES)[number];
  createdAt: string;
  approval?: { priority: (typeof PRIORITIES)[number]; at: string };
  claim?: { branch: string; worktree: string; at: string };
  resolution?: { at: string; commit?: string; reason?: string };
}
