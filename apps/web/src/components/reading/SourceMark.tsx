import type { ChangeLevel } from "@recense/contract";
import type { ReactNode } from "react";
import { ChangedMarker } from "../status/ChangedMarker.tsx";
import { QuietChangeLabel } from "./QuietChangeLabel.tsx";

export function SourceMark({
  revision,
  level,
  children,
}: {
  revision: number;
  level: ChangeLevel;
  children: ReactNode;
}) {
  return (
    <div className="em-source-mark" data-quiet={level === "quiet" ? "" : undefined}>
      {level === "full" && (
        <div className="em-source-label">
          <ChangedMarker revision={revision} />
        </div>
      )}
      {level === "quiet" && <QuietChangeLabel revision={revision} />}
      {children}
    </div>
  );
}
