import { createHash } from "node:crypto";
import { CliError } from "../http.ts";
import { remoteToRepoUrl, trimTrailingSlashes } from "./repo-url.ts";

function key(parts: string[]) {
  const hash = createHash("sha256");
  for (const part of parts) {
    const bytes = Buffer.from(part);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    hash.update(length).update(bytes);
  }
  return hash.digest("hex");
}
export const reviewKey = (instanceId: string, root: string, branch: string) => key(["code", instanceId, root, branch]);
export const docsKey = (instanceId: string, name: string) => key(["docs", instanceId, name]);
export const projectKey = (name: string) => key(["project", name]);

/** Match clones across transports without changing the identity used for review keys. */
export function projectRemoteKey(remote: string): string | undefined {
  // A repository that gets a derived repoUrl always gets the key of that address.
  const web = remoteToRepoUrl(remote);
  if (web) {
    const url = URL.parse(web);
    if (url) return `${url.hostname}${url.pathname}`;
  }
  if (!remote || /[\s\p{Cc}\p{Cf}\\]/u.test(remote) || /^(?:file:|[a-z]:\/)/i.test(remote)) return;
  let value = remote.split(/[?#]/, 1)[0] ?? "";
  if (!value.includes("://")) {
    if (/^(?:ssh|git|git\+ssh|ssh\+git|https?):\//i.test(value)) return;
    const scp = /^((?:[^@/:]+@)?(?:\[[a-f0-9:.]+\]|[^/:@]+)):\/?(.+)$/i.exec(value);
    if (!scp) return;
    value = `ssh://${scp[1]}/${scp[2]}`;
  }
  // Inspect the original path before URL can resolve dot segments or repair a missing host.
  const match = /^(?:ssh|git|git\+ssh|ssh\+git|https?):\/\/[^/]+\/(.+)$/i.exec(value);
  if (!match?.[1]) return;
  const path = trimTrailingSlashes(match[1]).replace(/\.git$/, "");
  // SSH hosts are opaque. Apply the same IPv4, percent-decoding and IDNA rules as the repoUrl.
  const opaqueHost = URL.parse(value)?.hostname;
  if (!opaqueHost) return;
  const host = URL.parse(`https://${opaqueHost}/`)?.hostname;
  if (!host) return;
  const key = `${host}/${path}`;
  return isProjectRemoteKey(key) ? key : undefined;
}

export function isProjectRemoteKey(key: string): boolean {
  if (/[\s\p{Cc}\p{Cf}\\?#]/u.test(key)) return false;
  const [host, ...path] = key.split("/");
  return (
    !!host &&
    host === host.toLowerCase() &&
    host !== "." &&
    host !== ".." &&
    URL.parse(`ssh://${host}`)?.hostname === host &&
    path.length > 0 &&
    path.every((part) => part !== "" && !/^(?:\.|%2e){1,2}$/i.test(part))
  );
}

export function normalizeRemote(remote: string): string {
  let value = remote.trim();
  if (!value.includes("://") && /^(?:[^@/]+@)?[^/:]+:.+/.test(value)) value = `ssh://${value.replace(":", "/")}`;
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.hostname = url.hostname.toLowerCase();
    url.search = "";
    url.hash = "";
    value = url.toString();
  } catch {
    if (value.includes("://")) throw new CliError("invalid origin URL");
    /* A local remote is a path, not a URL. */
  }
  return value.replace(/\/+$/, "").replace(/\.git$/, "");
}
