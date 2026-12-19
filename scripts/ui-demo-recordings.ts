import { accessSync, constants, mkdirSync, statSync, writeFileSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import type { PublishManifest } from "../packages/contract/src/manifest.ts";
import { png, publishedId } from "./perf/seed.ts";
import type { DemoRound } from "./screenshots/demo.ts";

function findFfmpeg(): string {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const candidate = join(dir, "ffmpeg");
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Try the next absolute PATH entry.
    }
  }
  throw new Error("ffmpeg not found; --recordings makes its synthetic recording with it");
}

export async function seedRecordings(
  { sealed, sealedRoot, env, server }: Parameters<DemoRound>[0],
): Promise<{ writeupReviewId: string; docReviewId: string }> {
  const ffmpeg = findFfmpeg();
  const folder = join(sealedRoot, "recordings");
  mkdirSync(folder, { mode: 0o700 });
  sealed.git(folder, env, "init", "-q");
  mkdirSync(join(folder, "media"), { mode: 0o700 });
  const video = "media/pattern.mp4";
  const screenshot = "media/before.png";
  const result = await sealed.run(ffmpeg, [
    "-v", "error", "-n", "-f", "lavfi", "-i", "testsrc2=d=20:s=640x360:r=30",
    "-c:v", "libx264", "-movflags", "+faststart",
    "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2:out_range=tv,format=yuv420p",
    join(folder, video),
  ], { cwd: folder, env });
  if (result.code !== 0)
    throw new Error(`ffmpeg exited with code ${result.code}: ${result.stderr.trim().slice(0, 300)}`);
  writeFileSync(join(folder, screenshot), png(36, 118, 163));

  async function publish(label: string, ...args: string[]): Promise<string> {
    const out = await server.cli(["publish", ...args], folder);
    try {
      const id = publishedId(out);
      if (id.trim()) return id;
    } catch {
      // Identify which of the two publications returned an unreadable result.
    }
    throw new Error(`Publishing the recording ${label} did not return a review ID`);
  }

  const recording = `![Synthetic test pattern](${video})`;
  writeFileSync(join(folder, "doc.md"),
    `# Test pattern\n\nWatch the colours move.\n\n${recording}\n\nThe clip lasts 20 seconds.\n`);
  const docReviewId = await publish("doc", folder, "--json");
  const manifest: PublishManifest = {
    version: 1, title: "Recording demo", topics: [],
    files: [{ path: "doc.md", role: "doc" }],
    media: [{ path: video }, { path: screenshot }],
    writeup: {
      overview: [
        `![Synthetic screenshot](${screenshot})`,
        recording,
        "```mermaid\nflowchart LR\n  Record --> Play\n```",
      ].join("\n\n"),
      tldr: "", decisions: null, topics: {},
    },
  };
  const file = join(sealedRoot, "recordings.json");
  writeFileSync(file, JSON.stringify(manifest), { mode: 0o600 });
  const writeupReviewId = await publish("writeup", "--manifest", file, "--key", "recordings-demo");
  return { writeupReviewId, docReviewId };
}
