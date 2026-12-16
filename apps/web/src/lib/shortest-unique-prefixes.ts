function sharedPrefixLength(id: string, neighbor = "") {
  let length = 0;
  while (length < id.length && id[length] === neighbor[length]) length++;
  return length;
}

export function shortestUniquePrefixes(ids: readonly string[], min: number): Map<string, string> {
  const sorted = ids.toSorted();
  // In sorted order, one of the two neighbors shares the longest prefix.
  return new Map(
    sorted.map((id, i) => {
      const shared = Math.max(sharedPrefixLength(id, sorted[i - 1]), sharedPrefixLength(id, sorted[i + 1]));
      return [id, id.slice(0, Math.max(min, shared + 1))];
    }),
  );
}
