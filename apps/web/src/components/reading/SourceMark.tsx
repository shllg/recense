import type { ChangeLevel } from "@recense/contract";
import type { ReactNode } from "react";
import { ChangedMarker, type ChangeRequest } from "../status/ChangedMarker.tsx";
import { QuietChangeLabel } from "./QuietChangeLabel.tsx";

export function SourceMark({
  revision,
  level,
  request,
  children,
}: {
  revision: number;
  level: ChangeLevel;
  request?: ChangeRequest;
  children: ReactNode;
}) {
  return (
    <div className="em-source-mark" data-quiet={level === "quiet" ? "" : undefined}>
      {level === "full" && (
        <div className="em-source-label">
          <ChangedMarker revision={revision} request={request} />
        </div>
      )}
      {level === "quiet" && <QuietChangeLabel revision={revision} request={request} />}
      {children}
    </div>
  );
}
