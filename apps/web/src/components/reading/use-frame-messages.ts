import { type FrameRect, FrameToParent } from "@recense/contract";
import { type RefObject, useEffect, useEffectEvent } from "react";

type Message<T extends FrameToParent["type"]> = Extract<FrameToParent, { type: T }>;
export type FrameMessageHandlers = {
  ready: () => void;
  away: () => void;
  navigate: (message: Message<"recense:navigate">) => void;
  jumped: (found: boolean) => void;
  issue: (number: number) => void;
  position: (message: Message<"recense:position">) => void;
  diagrams: (job: Message<"recense:diagrams">) => void;
  pdfEmbeds: (job: Message<"recense:pdf-embeds">) => void;
  image: (message: Message<"recense:image">) => void;
  threadClick: (threadId: string | null) => void;
  threadRect: (threadId: string, rect: FrameRect | null) => void;
  deselect: () => void;
  unpick: () => void;
  comment: () => void;
  ambiguous: () => void;
  span: (kind: "pick" | "selection", message: Message<"recense:anchor"> | Message<"recense:pick">) => void;
};

export function useFrameMessages(
  frame: RefObject<HTMLIFrameElement | null>,
  trust: { gone: RefObject<boolean>; readyNow: RefObject<boolean> },
  handlers: FrameMessageHandlers,
) {
  const receive = useEffectEvent((event: MessageEvent) => {
    if (trust.gone.current || !frame.current?.contentWindow || event.source !== frame.current.contentWindow) return;
    const parsed = FrameToParent.safeParse(event.data);
    if (!parsed.success) return;
    const message = parsed.data;
    if (message.type === "recense:ready") {
      if (trust.readyNow.current) handlers.away();
      else handlers.ready();
      return;
    }
    if (message.type === "recense:navigate") return handlers.navigate(message);
    if (!trust.readyNow.current) return;

    switch (message.type) {
      case "recense:jumped":
        return handlers.jumped(message.found);
      case "recense:issue":
        return handlers.issue(message.number);
      case "recense:position":
        return handlers.position(message);
      case "recense:diagrams":
        return handlers.diagrams(message);
      case "recense:pdf-embeds":
        return handlers.pdfEmbeds(message);
      case "recense:image":
        return handlers.image(message);
      case "recense:thread-click":
        return handlers.threadClick(message.threadId);
      case "recense:thread-rect":
        return handlers.threadRect(message.threadId, message.rect);
      case "recense:deselect":
        return handlers.deselect();
      case "recense:unpick":
        return handlers.unpick();
      case "recense:comment":
        return handlers.comment();
      case "recense:ambiguous":
        return handlers.ambiguous();
      case "recense:anchor":
        return handlers.span("selection", message);
      case "recense:pick":
        return handlers.span("pick", message);
      default: {
        const unreachable: never = message;
        return unreachable;
      }
    }
  });

  useEffect(() => {
    const listener = (event: MessageEvent) => receive(event);
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);
}
