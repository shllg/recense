export type IntegrationAgent = "Claude Code" | "Codex";

export type Integration = {
  id: string;
  name: string;
  summary: string;
  agents: readonly IntegrationAgent[];
  prompt: string;
  /** Names the `##` section of docs/usage.md whose one ```text prompt block must equal `prompt`. */
  docsHeading: string;
};

export const integrations: readonly Integration[] = [
  {
    id: "status-line",
    name: "Status line",
    summary: "Shows this branch's review in Claude Code's status line, such as “recense r3 · your turn”.",
    agents: ["Claude Code"],
    docsHeading: "Show the review in Claude Code's status line",
    prompt: `Add recense to my Claude Code status line. In my ~/.claude/settings.json, add a statusLine setting of type command that runs recense status --line.

Keep any existing status line by printing both: the existing command's output, a separator, then recense's line. Show me the change before saving it.`,
  },
  {
    id: "screen-recordings",
    name: "Screen recordings",
    summary: "Short real-time recordings of UI flows in your reviews.",
    agents: ["Claude Code", "Codex"],
    docsHeading: "Add screen recordings to reviews",
    prompt: `Set up screen recordings for this project, so you can attach short recordings of UI flows to recense reviews.

1. Pick how to record this project's UI without opening a window on my screen. For a web app, use what the project or your setup already has: chrome-devtools-mcp's screencast_start and screencast_stop, or Playwright's video recording. Otherwise, propose a tool and ask me before you add anything.
2. Record one short test flow on this machine. Check that the file plays and shows the flow.
3. Write the setup where this project keeps its agent instructions: the tool, how to start the app, its address, how to sign in, where recordings go (a folder git ignores), which changes get a recording, and what a recording may show if this team already has a rule about that; do not make one up. Never write a password or token into it.

Rules for every recording:
- Real time, one to one: never trim, pause, cut or speed up a recording, also not while you think. Plan the steps before you start recording, and give each step time on screen so a reviewer can follow it.
- One flow per recording. Aim for under 90 seconds. Go past 3 minutes only with the reason in the caption.
- Save as MP4 or WebM. When ffmpeg is installed, convert to H.264 MP4 so phones can play it. Without ffmpeg, tell me once that some phones can't play the recordings.
- Attach recordings to the recense review as the recense-review skill describes.

Show me the setup before you save it.`,
  },
];

export function agentsLabel(agents: readonly IntegrationAgent[]): string {
  return `Works with ${agents.join(" and ")}.`;
}
