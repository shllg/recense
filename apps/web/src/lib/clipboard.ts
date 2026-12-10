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

/** Copies text and reports success, selecting the supplied node or temporarily selecting the text if needed. */
export function copyText(text: string, settle: (copied: boolean) => void, select?: () => Node | null): void {
  const fallback = () => settle(copyWithSelection(text, select));
  try {
    navigator.clipboard.writeText(text).then(() => settle(true), fallback);
  } catch {
    fallback();
  }
}
