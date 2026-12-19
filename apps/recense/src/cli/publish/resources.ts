import { basename, relative, resolve, sep } from "node:path";
import {
  FilePath,
  isPdfPath,
  LIMITS,
  type PublishFile,
  type PublishManifest,
  pdfSignatureError,
} from "@recense/contract";
import { resolveDocLink, withoutDocQuery } from "@recense/core";
import { escapeReference } from "../escape.ts";
import { CliError } from "../http.ts";
import { assetWarning } from "./assets.ts";
import {
  checkPublishedFolders,
  inside,
  OversizedFile,
  outsideGitSegments,
  type PublishedFolder,
  readRegular,
  sourcePath,
} from "./read.ts";
import type { PublishOptions } from "./resolve.ts";
import { holdsPrivateKey, isSecretPath } from "./shortcut-walk.ts";

interface Candidate {
  path: string;
  source: string;
  label?: string;
  linkRoot?: string;
  folders: Set<PublishedFolder>;
  roots: string[];
}

function readFailure(name: string, error: unknown) {
  if (error instanceof OversizedFile) {
    const size = error.size === undefined ? "" : ` is ${(error.size / 1048576).toFixed(1)} MiB`;
    return new CliError(`${name}${size}; a PDF may be at most 25 MiB`);
  }
  return new CliError(`${name}: ${error instanceof CliError ? error.message : "PDF could not be read"}`);
}

function isRelativePdfLink(href: string) {
  if (href.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(href)) return false;
  const path = href.split(/[?#]/, 1)[0] ?? "";
  if (isPdfPath(path)) return true;
  try {
    return isPdfPath(decodeURIComponent(path));
  } catch {
    return false;
  }
}

export function collectResources(
  manifest: PublishManifest,
  root: string,
  roots: string[],
  gitDirs: string[],
  options: PublishOptions,
  warn: (line: string) => void,
) {
  const candidates = new Map<string, Candidate>();
  // Keep distinct sources until their guarded reads distinguish a real collision
  // from a link to a declared review path whose source has another name on disk.
  const keyOf = (path: string, source: string, linkRoot?: string) => JSON.stringify([path, source, linkRoot]);
  const declared = [
    ...(manifest.resources ?? []),
    ...manifest.files.filter((f) => f.role === "doc" && isPdfPath(f.path)),
  ];
  for (const [index, item] of declared.entries()) {
    if (!isPdfPath(item.source ?? item.path)) throw new CliError("resource source must end in .pdf");
    const source = resolve(root, item.source ?? item.path);
    candidates.set(keyOf(item.path, source), {
      path: item.path,
      source,
      label: `resources.${index}`,
      folders: new Set(options.docFolders?.get(item.path)),
      roots,
    });
  }
  if (candidates.size > LIMITS.resourcesPerRevision) throw new CliError("too many resources");
  const warned = new Set<string>();
  function warnLink(href: string, reason: string) {
    const line = assetWarning(href, reason);
    if (warned.has(line)) return;
    warned.add(line);
    warn(line);
  }
  function skipBaseLink(href: string) {
    if (!isRelativePdfLink(href)) return false;
    warnLink(href, "the HTML doc sets a base URL");
    return true;
  }
  let referenceBytes = 0;
  function link(base: string, folder: string, boundaries: readonly PublishedFolder[], href: string, html: boolean) {
    if (!isRelativePdfLink(href)) return false;
    const lookup = withoutDocQuery(href);
    const target = resolveDocLink(base, lookup, { has: isPdfPath });
    if (!target) {
      warnLink(href, "not a local visible PDF");
      return true;
    }
    if (html && lookup !== href) {
      warnLink(href, "an HTML link to a PDF cannot carry a query");
      return true;
    }
    const { path } = target;
    if (
      !FilePath.safeParse(path).success ||
      isSecretPath(basename(path)) ||
      path.split("/").some((part) => part.startsWith(".") || part === "node_modules")
    ) {
      warnLink(href, "not a local visible PDF");
      return true;
    }
    const source = resolve(folder, decodeURIComponent(lookup.split("#", 1)[0] ?? ""));
    if (!inside(folder, source)) {
      warnLink(href, "target leaves the linking folder");
      return true;
    }
    const key = keyOf(path, source, folder);
    const existing = candidates.get(key);
    if (!existing) {
      referenceBytes += Buffer.byteLength(path) + Buffer.byteLength(source);
      if (referenceBytes > LIMITS.publishJsonBytes) throw new CliError("publish request exceeds its size limit");
      candidates.set(key, {
        path,
        source,
        linkRoot: folder,
        folders: new Set(boundaries),
        roots: roots
          .filter((r) => inside(r, folder))
          .sort((a, b) => b.length - a.length)
          .slice(0, 1),
      });
    } else {
      for (const boundary of boundaries) existing.folders.add(boundary);
    }
    return true;
  }
  async function append(
    files: PublishFile[],
    add: (bytes: Buffer, read: () => Promise<Buffer>) => string,
    onFirst?: (path: string, bytes: Buffer) => Promise<void>,
  ) {
    const accepted = new Map<string, { actual: string; source: string }>();
    const skipped = new Map<string, string>();
    for (const { path, source, folders, roots: allowed, label, linkRoot } of candidates.values()) {
      const argument = label ? options.docArguments?.get(path) : undefined;
      const shown = escapeReference(argument ?? path);
      const walked = folders.size > 0;
      const bounds = [...folders];
      const check = (actual: string) => {
        checkPublishedFolders(actual, bounds);
        if (linkRoot && !inside(linkRoot, actual)) throw new CliError("target leaves the linking folder");
        if (!isPdfPath(actual)) throw new CliError("resource source must end in .pdf");
        if (!label || walked) {
          const boundary = allowed.find((r) => inside(r, actual));
          if (
            !boundary ||
            actual.split(sep).includes("node_modules") ||
            isSecretPath(basename(actual)) ||
            relative(boundary, actual)
              .split(sep)
              .some((part) => part.startsWith(".")) ||
            options.folderRoots?.some(
              (r) =>
                inside(r, actual) &&
                relative(r, actual)
                  .split(sep)
                  .slice(0, -1)
                  .some((part) => /^(?:secrets?|credentials?)$/i.test(part)),
            ) ||
            Array.from(actual).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
          )
            throw new CliError("target is outside the visible resource paths");
        }
      };
      const read = async () => {
        outsideGitSegments(source, root);
        if (!label && !allowed.some((r) => inside(r, source))) throw new CliError("target leaves the allowed root");
        if (!label || walked) check(source);
        const actual = await sourcePath(source, allowed, gitDirs, bounds);
        check(actual);
        const bytes = await readRegular(
          walked ? source : actual,
          LIMITS.assetBytes,
          allowed,
          undefined,
          gitDirs,
          (_, opened) => check(opened),
        );
        if (pdfSignatureError(bytes)) throw new CliError("invalid PDF signature");
        if (options.folderRoots?.some((r) => inside(r, actual)) && holdsPrivateKey(bytes))
          throw new CliError("may hold a secret");
        return { actual, bytes };
      };
      let actual: string;
      let bytes: Buffer;
      try {
        ({ actual, bytes } = await read());
      } catch (error) {
        if (argument !== undefined) throw readFailure(shown, error);
        if (error instanceof OversizedFile || (label && !walked))
          throw readFailure(label ? `${label}: ${shown}` : shown, error);
        if (!label && accepted.has(path) && (error as NodeJS.ErrnoException).code === "ENOENT") continue;
        const reason = error instanceof CliError ? error.message : "PDF could not be read";
        if (options.emptyShortcutError) skipped.set(source, reason);
        warn(assetWarning(path, reason));
        continue;
      }
      const previous = accepted.get(path);
      if (previous?.actual === actual) continue;
      if (previous !== undefined)
        throw new CliError(
          `conflicting PDF sources for ${shown}: ${escapeReference(previous.source)} and ${escapeReference(source)}`,
        );
      accepted.set(path, { actual, source });
      if (accepted.size > LIMITS.resourcesPerRevision) throw new CliError("too many resources");
      if (files.length >= LIMITS.filesPerRevision) throw new CliError("too many files in the review");
      const newBlob = add(bytes, async () => {
        try {
          return (await read()).bytes;
        } catch (error) {
          if (argument !== undefined) throw readFailure(shown, error);
          throw error;
        }
      });
      files.push({ path, role: "asset", oldPath: null, oldBlob: null, newBlob, flag: null });
      if (accepted.size === 1) await onFirst?.(path, bytes);
    }
    if (!accepted.size && options.emptyShortcutError) throw options.emptyShortcutError(skipped);
    return Array.from(accepted.values(), ({ actual }) => actual);
  }
  return { link, skipBaseLink, append };
}
