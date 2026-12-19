import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { LIMITS, TagName, tagNameKey } from "@recense/contract";
import type { Io } from "../../main.ts";
import {
  folderProjectKey,
  type Projects,
  projectName,
  readConfig,
  readConfigDocument,
  validateDocRoot,
  writeConfigDocument,
} from "../config.ts";
import { escapeReference } from "../escape.ts";
import { createGitSession } from "../git.ts";
import { CliError, printTerminalJson } from "../http.ts";
import { codeRoot, originRemote } from "../publish/context.ts";
import { projectRemoteKey } from "../publish/key.ts";

const usage =
  "Usage: recense config [list] | add docRoots <folder> | remove docRoots <folder> | set openBrowser true|false | remove projects <key> | project [set omitRepoUrl true|false | set name <name> | remove name | add tags <name> | remove tags <name>].";

function parseProject(args: string[]) {
  const [, action, key, value] = args;
  if (args.length === 1) return { key: "read" } as const;
  if (args.length === 3 && action === "remove" && key === "name") return { key, action } as const;
  if (args.length !== 4 || value === undefined) throw new CliError(usage);
  if (action === "set" && key === "omitRepoUrl" && (value === "true" || value === "false"))
    return { key, value: value === "true" } as const;
  if (action === "set" && key === "name") return { key, action, value } as const;
  if ((action === "add" || action === "remove") && key === "tags") return { key, action, value } as const;
  throw new CliError(usage);
}

/** Return a success line only for a change that needs writing. */
async function projectCommand(
  command: ReturnType<typeof parseProject>,
  projects: Projects,
  stateDir: string,
  cwd: string,
  io: Io,
): Promise<string | undefined> {
  const git = createGitSession();
  const { worktree, root } = await codeRoot(cwd, stateDir, git);
  const ownKey = worktree ? projectRemoteKey(await originRemote(root, git)) : root;
  if (command.key === "read") {
    const match = worktree ? ownKey : folderProjectKey(projects, [root]);
    const entry = match ? projects[match] : undefined;
    await printTerminalJson(io, {
      project: entry ? match : null,
      omitRepoUrl: worktree ? (entry?.omitRepoUrl ?? false) : false,
      tags: entry?.tags ?? [],
      name: worktree ? null : (entry?.name ?? null),
    });
    return;
  }
  if (!ownKey)
    throw new CliError("recense matches a repository by its origin remote, and this repository has no usable one");
  if (command.key === "omitRepoUrl" && !worktree)
    throw new CliError("omitRepoUrl applies to a repository; run this inside one");
  if (command.key === "name" && worktree)
    throw new CliError("a repository's reviews show the repository's name; set name for a folder outside a repository");
  if (!worktree) await validateDocRoot(root, homedir(), stateDir);

  const entry = projects[ownKey] ?? {};
  let message: string;
  if (command.key === "omitRepoUrl") {
    if (command.value) entry.omitRepoUrl = true;
    else delete entry.omitRepoUrl;
    message = `recense: omitRepoUrl is now ${command.value}`;
  } else if (command.key === "name") {
    if (command.action === "set") {
      const name = projectName(command.value);
      if (!name) throw new CliError("invalid project name");
      entry.name = name;
      message = `recense: name is now ${escapeReference(name)}`;
    } else {
      delete entry.name;
      message = "recense: removed name";
    }
  } else {
    const parsed = TagName.safeParse(command.value);
    if (!parsed.success) throw new CliError("invalid tag name");
    const tag = parsed.data;
    const tagKey = tagNameKey(tag);
    const tags = entry.tags ?? [];
    const index = tags.findIndex((name) => tagNameKey(name) === tagKey);
    if (command.action === "add") {
      if (index !== -1) {
        io.stdout(`recense: ${escapeReference(tag)} is already in tags\n`);
        return;
      }
      if (tags.length >= LIMITS.agentItemTags) throw new CliError(`Use at most ${LIMITS.agentItemTags} distinct tags.`);
      tags.push(tag);
      message = `recense: added ${escapeReference(tag)} to tags`;
    } else {
      if (index === -1) throw new CliError(`${escapeReference(tag)} is not in tags`);
      tags.splice(index, 1);
      message = `recense: removed ${escapeReference(tag)} from tags`;
    }
    entry.tags = tags;
  }
  if (!entry.tags?.length) delete entry.tags;
  if (!entry.omitRepoUrl) delete entry.omitRepoUrl;
  if (Object.keys(entry).length) projects[ownKey] = entry;
  else delete projects[ownKey];
  return message;
}

export async function configCommand(
  stateDir: string,
  configDir: string,
  args: string[],
  io: Io,
  cwd: string,
  terminal = process.stdin.isTTY === true && process.stdout.isTTY === true,
): Promise<void> {
  const [action = "list", key, value] = args;
  const list = action === "list" && args.length <= 1;
  const folder = (action === "add" || action === "remove") && key === "docRoots" && value !== "";
  const setting = action === "set" && key === "openBrowser" && (value === "true" || value === "false");
  const removeProject = action === "remove" && key === "projects" && value !== "";
  const project = action === "project" ? parseProject(args) : undefined;
  // Config's usage errors, like its other errors, exit 1.
  if (!list && !project && (args.length !== 3 || (!folder && !setting && !removeProject))) throw new CliError(usage);

  // Every form that writes the file needs the owner at a terminal; an agent may run only the reads.
  if (!list && project?.key !== "read" && !terminal)
    throw new CliError("recense config changes need a terminal; run it yourself");

  const options = { cwd, warn: io.stderr, repositoryPolicy: "refuse" as const };
  if (list) {
    const { docRoots, openBrowser, projects = {} } = await readConfig(stateDir, configDir, options);
    return printTerminalJson(io, { docRoots, openBrowser, projects });
  }
  const config = await readConfigDocument(stateDir, configDir, options);
  let message: string;
  if (project) {
    config.projects ??= {};
    const change = await projectCommand(project, config.projects, stateDir, cwd, io);
    if (!change) return;
    message = change;
  } else if (removeProject && value) {
    if (!config.projects || !Object.hasOwn(config.projects, value))
      throw new CliError(`${escapeReference(value)} is not in projects`);
    delete config.projects[value];
    message = `recense: removed ${escapeReference(value)} from projects`;
  } else if (action === "set") {
    config.openBrowser = value === "true";
    message = `recense: openBrowser is now ${config.openBrowser}`;
  } else {
    const path = resolve(value as string);
    if (action === "add") {
      const actual = await docRoot(path);
      await validateDocRoot(actual, homedir(), stateDir);
      if (config.docRoots.includes(actual)) {
        io.stdout(`recense: ${escapeReference(actual)} is already in docRoots\n`);
        return;
      }
      config.docRoots.push(actual);
      message = `recense: added ${escapeReference(actual)} to docRoots`;
    } else {
      let index = config.docRoots.indexOf(value as string);
      if (index === -1) index = config.docRoots.indexOf(path);
      if (index === -1) {
        const actual = await realpath(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
          throw new CliError(`${escapeReference(path)} cannot be read`);
        });
        if (actual !== undefined) index = config.docRoots.indexOf(actual);
      }
      if (index === -1) throw new CliError(`${escapeReference(path)} is not in docRoots`);
      const [entry] = config.docRoots.splice(index, 1);
      message = `recense: removed ${escapeReference(entry as string)} from docRoots`;
    }
  }
  await writeConfigDocument(configDir, config);
  io.stdout(`${message}\n`);
}

async function docRoot(path: string): Promise<string> {
  let actual: string;
  let directory: boolean;
  try {
    actual = await realpath(path);
    directory = (await stat(actual)).isDirectory();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new CliError(`${escapeReference(path)} does not exist`);
    if (code === "ENOTDIR") throw new CliError(`${escapeReference(path)} is not a folder`);
    throw new CliError(`${escapeReference(path)} cannot be read`);
  }
  if (!directory) throw new CliError(`${escapeReference(path)} is not a folder`);
  return actual;
}
