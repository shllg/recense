import { Slot } from "@radix-ui/react-slot";
import * as Primitive from "@radix-ui/react-tooltip";
import {
  type ComponentProps,
  createContext,
  type FocusEvent,
  type ReactElement,
  type ReactNode,
  useContext,
  useRef,
  useState,
} from "react";
import { onKeyboardFocus } from "../../lib/keyboard-navigation.ts";
import { hasOpenRadixLayerOutside, recordTooltipEscape } from "../../lib/tooltip-escape.ts";
import { Kbd } from "./Kbd.tsx";
import "./Tooltip.css";

const ProviderPresent = createContext(false);

export function TooltipProvider(props: ComponentProps<typeof Primitive.Provider>) {
  return (
    <ProviderPresent.Provider value={true}>
      <Primitive.Provider delayDuration={350} {...props} />
    </ProviderPresent.Provider>
  );
}

export interface TooltipProps {
  content: ReactNode;
  kbd?: string;
  side?: "top" | "bottom";
  open?: boolean;
  onEscapeKeyDown?: ComponentProps<typeof Primitive.Content>["onEscapeKeyDown"];
  children: ReactElement<{ disabled?: boolean }>;
}

// Opening a Radix tooltip dismisses its neighbors, including a tab count's own tooltip.
function Trigger({
  active,
  onFocus,
  onPointerMove,
  children,
  ...props
}: ComponentProps<typeof Slot> & { active: boolean; children: TooltipProps["children"] }) {
  const triggerProps = {
    ...props,
    onFocus: (event: FocusEvent<HTMLElement>) => {
      if (active && onFocus) onKeyboardFocus(event.nativeEvent, () => onFocus(event));
    },
    onPointerMove: active ? onPointerMove : undefined,
  };
  if (!("disabled" in children.props)) return <Slot {...triggerProps}>{children}</Slot>;
  // Keep the control mounted. Only the disabled hover target needs a box of its own.
  const hoverWrapper = children.props.disabled && active;
  return (
    <span
      {...(hoverWrapper ? triggerProps : {})}
      className={hoverWrapper ? "inline-flex cursor-not-allowed [&>button]:pointer-events-none" : "contents"}
    >
      <Slot {...(hoverWrapper ? {} : triggerProps)}>{children}</Slot>
    </span>
  );
}

export function Tooltip({ content, kbd, side = "top", open, onEscapeKeyDown, children }: TooltipProps) {
  const providerPresent = useContext(ProviderPresent);
  const trigger = useRef<HTMLButtonElement>(null);
  const [triggerOpen, setTriggerOpen] = useState(false);
  const hasContent = content != null && content !== false && content !== "";
  if (!hasContent && triggerOpen) setTriggerOpen(false);
  const tooltip = (
    <Primitive.Root
      open={hasContent && (open ?? triggerOpen)}
      onOpenChange={(next) => setTriggerOpen(next && hasContent && !hasOpenRadixLayerOutside(trigger.current))}
      delayDuration={350}
    >
      <Primitive.Trigger asChild ref={trigger}>
        <Trigger active={hasContent}>{children}</Trigger>
      </Primitive.Trigger>
      <Primitive.Portal>
        <Primitive.Content
          hideWhenDetached
          onEscapeKeyDown={(event) => {
            onEscapeKeyDown?.(event);
            if (!hasOpenRadixLayerOutside()) recordTooltipEscape(event);
          }}
          side={side}
          sideOffset={6}
          collisionPadding={8}
          className="z-(--z-tooltip) flex animate-[em-tooltip_var(--dur-1)_var(--ease-out)] max-w-[min(var(--radix-tooltip-content-available-width),24rem)] items-center gap-1.5 [overflow-wrap:anywhere] rounded-sm bg-inverse px-2 py-1 font-sans text-12 font-normal leading-(--lh-snug) text-fg-inverse data-[side=bottom]:[--tooltip-offset:-2px]"
        >
          {content}
          {kbd && !children.props.disabled && (
            <Kbd className="shrink-0 whitespace-nowrap border-[oklch(from_var(--n-500)_0.6_c_h_/_0.5)] bg-transparent text-inherit">
              {kbd}
            </Kbd>
          )}
        </Primitive.Content>
      </Primitive.Portal>
    </Primitive.Root>
  );
  return providerPresent ? tooltip : <TooltipProvider>{tooltip}</TooltipProvider>;
}
