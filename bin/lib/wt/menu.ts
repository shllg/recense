import type { Command, CommandTable } from "./command.ts";
import { canInteract, menu } from "./interactive.ts";
import { commands as issueCommands } from "./issues.ts";
import { commands as worktreeCommands } from "./worktree.ts";

const menuCommand: Command = async ({ repo }) => {
  const list = worktreeCommands.list as Command;
  if (!canInteract()) return await list({ repo, args: [] });
  const choice = menu(repo);
  if (!choice) return 0;
  const table: CommandTable = choice === "issues" ? issueCommands : worktreeCommands;
  return await (table[choice] as Command)({ repo, args: [] });
};

export const commands: CommandTable = { menu: menuCommand };
