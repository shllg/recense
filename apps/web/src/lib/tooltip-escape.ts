// Radix prevents the native keydown when it dismisses a Tooltip in document capture.
const tooltipEscapes = new WeakSet<KeyboardEvent>();

// Radix content carries both the layer role and data-state. The app's inline dialogs have only the role.
export function hasOpenRadixLayerOutside(trigger: Element | null = null) {
  const layers = document.querySelectorAll(
    '[data-state="open"]:is([role="menu"], [role="dialog"], [role="alertdialog"])',
  );
  return Array.from(layers).some((layer) => !layer.contains(trigger));
}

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
