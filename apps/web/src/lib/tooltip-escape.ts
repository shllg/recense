// Radix prevents the native keydown when it dismisses a Tooltip in document capture.
const tooltipEscapes = new WeakSet<KeyboardEvent>();

export function recordTooltipEscape(event: KeyboardEvent) {
  if (!event.defaultPrevented) tooltipEscapes.add(event);
}

export function keyAlreadyHandled(event: KeyboardEvent) {
  return event.defaultPrevented && !tooltipEscapes.has(event);
}

// Once a real layer handles the key, outer listeners must leave it alone.
export function consumeEscape(event: KeyboardEvent) {
  tooltipEscapes.delete(event);
  event.preventDefault();
}
