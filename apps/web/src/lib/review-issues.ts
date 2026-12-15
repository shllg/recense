import type { IssueRef } from "@recense/contract";
import { createContext } from "react";

export const ReviewIssues = createContext<{ repoUrl: string; refs: IssueRef[] } | null>(null);
