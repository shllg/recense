const MAX_SHEBANG_CHARS = 256;
const envOptionsWithValue = new Set(["-u", "--unset", "-C", "--chdir", "-P", "-a", "--argv0"]);

/** Source language named by a first-line shebang. Interpreter arguments are never evaluated. */
export function shebangLanguage(text: string): "rb" | "sh" | "py" | "js" | undefined {
  if (!text.startsWith("#!")) return;
  // Allow room for CRLF so the limit applies to the line itself.
  const prefix = text.slice(0, MAX_SHEBANG_CHARS + 2);
  const newline = prefix.indexOf("\n");
  const line = (newline === -1 ? prefix : prefix.slice(0, newline)).replace(/\r$/, "");
  if (line.length > MAX_SHEBANG_CHARS) return;

  const [command, ...args] = line.slice(2).trim().split(/\s+/);
  let interpreter = command?.split("/").at(-1);
  if (interpreter === "env") {
    const words = args.values();
    for (const word of words) {
      if (envOptionsWithValue.has(word)) {
        words.next();
        continue;
      }
      if (word.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue;
      interpreter = word.split("/").at(-1);
      break;
    }
  }
  switch (interpreter) {
    case "ruby":
      return "rb";
    case "sh":
    case "bash":
    case "zsh":
      return "sh";
    case "node":
    case "nodejs":
      return "js";
    default:
      if (interpreter && /^python(?:2|3(?:\.\d+)?)?$/.test(interpreter)) return "py";
  }
}
