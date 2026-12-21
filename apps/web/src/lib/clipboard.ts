function copyNode(node: Node, selection: Selection): boolean {
  try {
    const range = document.createRange();
    range.selectNodeContents(node);
    selection.removeAllRanges();
    selection.addRange(range);
    return typeof document.execCommand === "function" && document.execCommand("copy");
  } catch {
    return false;
  }
}

function copyWithSelection(text: string, select?: () => Node | null): boolean {
  const node = select?.();
  if (select && !node) return false;
  const selection = window.getSelection();
  if (!selection) return false;
  if (node) return copyNode(node, selection);

  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  const hadSelection = selection.rangeCount > 0;
  const span = document.createElement("span");
  span.setAttribute("aria-hidden", "true");
  span.className = "fixed top-0 left-0 whitespace-pre select-text opacity-0 pointer-events-none";
  span.textContent = text;
  document.body.append(span);
  try {
    return copyNode(span, selection);
  } finally {
    span.remove();
    try {
      if (hadSelection && anchorNode && focusNode) {
        selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
      } else {
        selection.removeAllRanges();
      }
    } catch {
      selection.removeAllRanges();
    }
  }
}

let latestCopy = 0;

/**
 * Copies text and reports success, selecting the supplied node or temporarily selecting the text if needed.
 * If a newer copy has started, the older copy skips the fallback.
 */
export function copyText(text: string, settle: (copied: boolean) => void, select?: () => Node | null): void {
  const currentCopy = ++latestCopy;
  const fallback = () => settle(currentCopy === latestCopy && copyWithSelection(text, select));
  try {
    navigator.clipboard.writeText(text).then(() => settle(true), fallback);
  } catch {
    fallback();
  }
}

/** Safari needs the write itself inside the gesture, even when the text comes from a request. */
export async function copyPromisedText(text: Promise<string>): Promise<boolean> {
  const currentCopy = ++latestCopy;
  if (typeof ClipboardItem === "function" && typeof navigator.clipboard?.write === "function") {
    const blob = text.then((value) => new Blob([value], { type: "text/plain" }));
    try {
      const item = new ClipboardItem({ "text/plain": blob });
      await Promise.all([blob, navigator.clipboard.write([item])]);
      return true;
    } catch (error) {
      // Some implementations accept only immediate values and throw before reading the promise.
      await blob;
      if (!(error instanceof TypeError)) return false;
    }
  }
  const value = await text;
  if (currentCopy !== latestCopy) return false;
  return new Promise((resolve) => copyText(value, resolve));
}
