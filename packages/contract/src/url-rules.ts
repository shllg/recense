export const LINKS = { perRevision: 8, urlChars: 2048, labelChars: 60 } as const;

// Whitespace, control and format characters (bidi marks, zero-width joiners) never belong in a URL or label.
const unsafeChars = /[\s\p{Cc}\p{Cf}]/u;

export function parseHttps(value: string, Url = URL): URL | null {
  if (value.length > LINKS.urlChars || unsafeChars.test(value) || !/^https:\/\//i.test(value)) return null;
  try {
    const url = new Url(value);
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.hostname === "") return null;
    return url;
  } catch {
    return null;
  }
}

const host = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/;
const segment = /^[A-Za-z0-9._-]+$/;

/** `https://host/owner/name`, nothing else: the base for issue links. */
export function isRepoUrl(value: string, Url = URL) {
  const url = parseHttps(value, Url);
  if (url === null) return false;
  if (url.search !== "" || url.hash !== "" || url.host !== url.host.toLowerCase()) return false;
  const [authority = "", ...path] = value.slice("https://".length).split("/");
  if (!host.test(authority) || path.length !== 2) return false;
  return (
    path.every((part) => segment.test(part) && part !== "." && part !== "..") && url.pathname === `/${path.join("/")}`
  );
}
