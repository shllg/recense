import * as Primitive from "@radix-ui/react-tooltip";
import { type ComponentProps, createContext, type ReactElement, type ReactNode, useContext } from "react";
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
  onOpenChange?: (open: boolean) => void;
  onEscapeKeyDown?: ComponentProps<typeof Primitive.Content>["onEscapeKeyDown"];
  children: ReactElement<{ disabled?: boolean }>;
}

export function Tooltip({ content, kbd, side = "top", open, onOpenChange, onEscapeKeyDown, children }: TooltipProps) {
  const providerPresent = useContext(ProviderPresent);
  const tooltip = (
    <Primitive.Root open={open} onOpenChange={onOpenChange} delayDuration={350}>
      <Primitive.Trigger asChild>
        {children.props.disabled ? (
          <span className="inline-flex cursor-not-allowed [&>button]:pointer-events-none">{children}</span>
        ) : (
          children
        )}
      </Primitive.Trigger>
      <Primitive.Portal>
        <Primitive.Content
          onEscapeKeyDown={onEscapeKeyDown}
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
