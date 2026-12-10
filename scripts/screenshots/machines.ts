// Extra machine origins for the screenshot inbox, each with its own attached CLI and fixture clones.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  applyFixture,
  createFixtureCommitter,
  FIXTURE_START,
  MACHINE_PUBLISH_ORDER,
  MACHINES,
  REMOTE_URL,
  smallReview,
} from "./content.ts";
import { assertSealedPaths, canonicalPath, childEnvironment, inside } from "./safety.ts";
import { createEnvironmentFolders, type createSealedLifecycle, gitConfigText } from "./sealed.ts";

interface MachineContext {
  sealed: Pick<ReturnType<typeof createSealedLifecycle>, "pairingLink" | "run" | "git">;
  entry: string;
  sealedRoot: string;
  tmpDir: string;
  realStateDirs: readonly string[];
  hubEnv: Record<string, string>;
  origin: string;
  identity: { name: string; email: string };
  hubRepo: string;
  hubNotes: string;
  fixturesDir: string;
}

interface PublishCommand {
  cwd: string;
  args: string[];
}

const step = (text: string) => console.log(`- ${text}`);

export async function attachMachines({
  sealed, entry, sealedRoot, tmpDir, realStateDirs, hubEnv, origin, identity, hubRepo, hubNotes, fixturesDir,
}: MachineContext): Promise<void> {
  const commands = new Map<string, { env: Record<string, string>; review: PublishCommand; pub: PublishCommand }>();
  const machinesRoot = join(sealedRoot, "machines");
  mkdirSync(machinesRoot, { mode: 0o700 });
  const commit = createFixtureCommitter(sealed.git, hubEnv, FIXTURE_START + 86_400);
  for (const { id, name, review, pub } of MACHINES) {
    step(`attaching ${name}`);
    const machineRoot = join(machinesRoot, name);
    mkdirSync(machineRoot, { mode: 0o700 });
    const env = childEnvironment(machineRoot, process.platform);
    const recenseHome = env.RECENSE_HOME as string;
    assertSealedPaths({ root: sealedRoot, tmpDir, recenseHome, realStateDirs }, canonicalPath);
    if (!inside(canonicalPath(sealedRoot), canonicalPath(machineRoot)))
      throw new Error("The machine directory must resolve inside the sealed root");
    createEnvironmentFolders(env);
    writeFileSync(env.GIT_CONFIG_GLOBAL as string, gitConfigText(identity));
    writeFileSync(join(recenseHome, "instance.json"), JSON.stringify({ id, name }), { mode: 0o600 });

    const link = await sealed.pairingLink(entry, sealedRoot, hubEnv, origin, "machine");
    const attached = await sealed.run(process.execPath, [entry, "attach", link], { cwd: machineRoot, env });
    if (attached.code !== 0 || !attached.stderr.includes("recense: attached to")) {
      const diagnostic = attached.stderr.replaceAll(link, "[redacted]").trim().slice(0, 300);
      throw new Error(`recense attach on ${name} failed (exit ${attached.code}): ${diagnostic}`);
    }

    const git = (cwd: string, ...args: string[]) => sealed.git(cwd, env, ...args);
    const repos = join(machineRoot, "repos");
    mkdirSync(repos);
    const repo = join(repos, "recense");
    git(repos, "clone", "-q", hubRepo, repo);
    const base = git(repo, "rev-parse", "origin/main");
    git(repo, "remote", "set-url", "origin", REMOTE_URL);
    const notes = join(repos, "notes");
    git(repos, "clone", "-q", hubNotes, notes);
    git(notes, "remote", "remove", "origin");

    git(repo, "checkout", "-q", "-b", review.branch, base);
    applyFixture(fixturesDir, review.fixture, repo);
    git(repo, "add", "-A");
    commit(repo, review.message, env);
    const head = git(repo, "rev-parse", "HEAD");
    applyFixture(fixturesDir, pub.fixture, notes);
    git(notes, "add", "-A");
    commit(notes, `docs: add ${pub.path}`, env);

    const folder = join(machineRoot, "reviews", review.topic.slug);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const file = join(folder, "review.json");
    const manifest = { ...smallReview(review.title, review.topic, [review.path]), base, head };
    writeFileSync(file, JSON.stringify(manifest), { mode: 0o600 });
    commands.set(name, {
      env,
      review: { cwd: repo, args: ["publish", "--manifest", file] },
      pub: { cwd: notes, args: ["publish", pub.path, "--title", pub.title, "--json"] },
    });
  }

  step("publishing from the other machines");
  for (const [name, kind] of MACHINE_PUBLISH_ORDER) {
    const machine = commands.get(name);
    if (!machine) throw new Error(`Missing fixture machine: ${name}`);
    const { cwd, args } = machine[kind];
    const result = await sealed.run(process.execPath, [entry, ...args], { cwd, env: machine.env });
    if (result.code !== 0)
      throw new Error(`recense publish on ${name} failed (exit ${result.code}): ${result.stderr.trim().slice(0, 300)}`);
    let response: { reviewId?: unknown } | null;
    try {
      response = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "");
    } catch {
      throw new Error(`recense publish on ${name} did not return JSON`);
    }
    if (typeof response?.reviewId !== "string")
      throw new Error(`recense publish on ${name} did not return a reviewId`);
  }
}
