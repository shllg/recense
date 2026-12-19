/** The renderer and the reader compare viewport names the same way, keeping the spelling for display. */
export function viewportKey(name: string) {
  return name.toLowerCase().replace(/\s+/g, " ");
}

export function mediaLabel(alt: string) {
  const text = alt.trim();
  const word = /^(before|after|diff)\b/i.exec(text)?.[0];
  if (!word) return;
  const rest = text.slice(word.length).replace(/^[\s,:;–—(-]+/, "");
  let end = rest.length;
  while (end && /[\s)]/.test(rest.charAt(end - 1))) end--;
  const name = rest.slice(0, end);
  return { kind: word.toLowerCase(), name, key: viewportKey(name) };
}
