import type { RenderedBlock } from "@recense/contract";
import { Ellipsis, Link, MessageSquarePlus } from "lucide-react";
import type { ReactNode } from "react";
import { useChangeLevel } from "../../lib/layout-store.ts";
import { ChangedMarker, type ChangeRequest } from "../status/ChangedMarker.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Menu } from "../ui/Menu.tsx";
import { BlockView } from "./BlockView.tsx";
import { QuietChangeLabel } from "./QuietChangeLabel.tsx";

const gutterButton = "h-[24px] w-[20px] md:w-[24px]";

function BlockChange({
  revision,
  continues,
  request,
}: {
  revision: number;
  continues: boolean;
  request?: ChangeRequest;
}) {
  const level = useChangeLevel();
  if (level === "off") return null;
  return (
    <>
      <span
        aria-hidden="true"
        className={`em-reading-block__change absolute bg-changed-line ${level === "quiet" ? "w-px opacity-55" : "w-0.5"}`}
      />
      {level === "quiet" ? (
        <QuietChangeLabel revision={revision} request={request} />
      ) : (
        !continues && (
          <div className="em-reading-block__marker mb-1.5 flex">
            <ChangedMarker revision={revision} request={request} />
          </div>
        )
      )}
    </>
  );
}

export function Block({
  block,
  drift,
  jump,
  changedIn,
  continuesChange,
  request,
  commenting,
  picked,
  actions,
  children,
}: {
  block: RenderedBlock;
  drift?: boolean;
  jump: boolean;
  changedIn?: number;
  continuesChange: boolean;
  request?: ChangeRequest;
  commenting: boolean;
  picked: boolean;
  actions?: { comment: () => void; copy?: () => void };
  children?: ReactNode;
}) {
  const noun = ["heading", "chart", "diagram"].includes(block.kind) ? block.kind : "block";
  const menuLabel = `${noun.charAt(0).toUpperCase()}${noun.slice(1)} actions`;
  return (
    <div
      className={jump ? "em-reading-block relative" : "em-reading-block relative rounded-sm"}
      data-pick-block={actions ? block.id : undefined}
      data-picked={picked ? "" : undefined}
      aria-current={picked || undefined}
      data-jump={jump ? "" : undefined}
      data-drift={drift ? "" : undefined}
      data-commenting={commenting ? "" : undefined}
      data-change-continuation={changedIn !== undefined && continuesChange ? "" : undefined}
    >
      {changedIn !== undefined && <BlockChange revision={changedIn} continues={continuesChange} request={request} />}
      {actions && (
        <span className="em-reading-block__comment">
          <IconButton
            tabIndex={-1}
            icon={MessageSquarePlus}
            label={`Comment on ${noun}`}
            size="sm"
            variant="ghost"
            className={gutterButton}
            onMouseUpCapture={(event) => event.stopPropagation()}
            onKeyUpCapture={(event) => event.stopPropagation()}
            onClick={actions.comment}
          />
          <Menu
            label={menuLabel}
            size="sm"
            trigger={
              <IconButton
                data-block-actions=""
                tabIndex={-1}
                icon={Ellipsis}
                label={menuLabel}
                size="sm"
                variant="ghost"
                className={gutterButton}
                onMouseUpCapture={(event) => event.stopPropagation()}
                onKeyUpCapture={(event) => event.stopPropagation()}
              />
            }
            items={[
              { label: "Comment", icon: MessageSquarePlus, opensDialog: true, onSelect: actions.comment },
              ...(actions.copy ? [{ label: "Copy link", icon: Link, onSelect: actions.copy }] : []),
            ]}
          />
        </span>
      )}
      <BlockView block={block} />
      {children}
    </div>
  );
}
