// pnpm test:media-seek presses Chromium's native time bar in the writeup and a Markdown pub.
// The synthetic recording, git repo, server, CLI and browser profile share one throwaway root.
// This is an on-demand check. No gate or CI runs it.
import { accessSync, constants, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PublishManifest } from "../packages/contract/src/manifest.ts";
import { type Cli, IDENTITY, publishedId } from "./perf/seed.ts";
import { type Browser, type Page, PHONE } from "./screenshots/browser.ts";
import { createSealedLifecycle } from "./screenshots/sealed.ts";

const entry = fileURLToPath(new URL("../apps/recense/dist/recense.mjs", import.meta.url));
const LAPTOP = { width: 1280, height: 800, scale: 1, mobile: false };
const USAGE = "Usage: node scripts/media-seek.ts [--keep] [--chromium <path>]";

export function parseArgs(argv: string[]) {
  const options = { keep: false, chromium: undefined as string | undefined };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--keep") options.keep = true;
    else if (flag === "--chromium" && value && !value.startsWith("--")) {
      options.chromium = resolve(value);
      i++;
    } else throw new Error(USAGE);
  }
  return options;
}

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
  throw new Error("ffmpeg not found; the check makes its synthetic recording with it");
}

async function seed(
  sealed: ReturnType<typeof createSealedLifecycle>,
  root: string,
  env: Record<string, string>,
  ffmpeg: string,
  cli: Cli,
) {
  const folder = join(root, "content");
  mkdirSync(join(folder, "media"), { recursive: true });
  sealed.git(folder, env, "init", "-q");
  const path = "media/pattern.mp4";
  const result = await sealed.run(
    ffmpeg,
    [
      "-v",
      "error",
      "-n",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=d=20:s=640x360:r=30",
      "-c:v",
      "libx264",
      "-movflags",
      "+faststart",
      "-vf",
      "scale=trunc(iw/2)*2:trunc(ih/2)*2:out_range=tv,format=yuv420p",
      join(folder, path),
    ],
    { cwd: folder, env },
  );
  if (result.code !== 0)
    throw new Error(`ffmpeg exited with code ${result.code}: ${result.stderr.trim().slice(0, 300)}`);

  const recording = `![Synthetic test pattern](${path})`;
  writeFileSync(
    join(folder, "doc.md"),
    `# Test pattern\n\nWatch the colours move.\n\n${recording}\n\nThe clip lasts 20 seconds.\n`,
  );
  const pub = publishedId(await cli(["publish", folder, "--json"], folder));
  const manifest: PublishManifest = {
    version: 1,
    title: "Test pattern review",
    topics: [],
    files: [{ path: "doc.md", role: "doc" }],
    media: [{ path }],
    writeup: { tldr: "A moving test pattern.", overview: recording, decisions: null, topics: {} },
  };
  const file = join(root, "manifest.json");
  writeFileSync(file, JSON.stringify(manifest), { mode: 0o600 });
  const review = publishedId(await cli(["publish", "--manifest", file, "--key", "media-seek"], folder));
  return { writeup: `/r/${review}?tab=writeup`, pub: `/r/${pub}?tab=docs&doc=doc.md` };
}

interface DomNode {
  nodeId: number;
  attributes?: string[];
  children?: DomNode[];
  shadowRoots?: DomNode[];
}

export function timelineNodeIds(root: DomNode, videoId?: number): number[] {
  const ids: number[] = [];
  function visit(node: DomNode, inScope: boolean) {
    const include = inScope || node.nodeId === videoId;
    // CDP returns alternating attribute names and values.
    const attrs = node.attributes ?? [];
    for (let i = 0; include && i < attrs.length; i += 2) {
      if (attrs[i] === "pseudo" && attrs[i + 1] === "-webkit-media-controls-timeline") ids.push(node.nodeId);
    }
    node.children?.forEach((child) => visit(child, include));
    node.shadowRoots?.forEach((shadow) => visit(shadow, include));
  }
  visit(root, videoId === undefined);
  return ids;
}

type Quad = readonly [number, number, number, number, number, number, number, number];
type Point = { x: number; y: number };

export function pressPoint(content: Quad, fraction: number): Point {
  const [left, top, right, , , bottom] = content;
  if (!(right > left && bottom > top)) throw new Error("The time bar has no visible area");
  return { x: left + (right - left) * fraction, y: (top + bottom) / 2 };
}

export function withinTarget(time: number, duration: number, target: number, tolerance: number): boolean {
  return Number.isFinite(duration) && duration > 0 && Math.abs(time - duration * target) <= duration * tolerance;
}

interface SeekCheck {
  name: string;
  view: "writeup" | "pub";
  action: "click" | "playing" | "drag" | "touch" | "blocked";
  target: number;
  lightbox?: boolean;
}

type Check = SeekCheck | { name: string; view: "writeup"; action: "keyboard"; lightbox: true };

const checks: Check[] = [
  { name: "writeup-click-paused", view: "writeup", action: "click", target: 0.5 },
  { name: "writeup-click-playing", view: "writeup", action: "playing", target: 0.75 },
  { name: "writeup-drag", view: "writeup", action: "drag", target: 0.8 },
  { name: "pub-click", view: "pub", action: "click", target: 0.5 },
  { name: "pub-touch-phone", view: "pub", action: "touch", target: 0.5 },
  { name: "blocked-press-fails", view: "writeup", action: "blocked", target: 0.5 },
  { name: "writeup-lightbox-click", view: "writeup", action: "click", target: 0.75, lightbox: true },
  { name: "writeup-lightbox-keyboard", view: "writeup", action: "keyboard", lightbox: true },
  { name: "pub-lightbox-touch", view: "pub", action: "touch", target: 0.5, lightbox: true },
];

const frames = "new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))";
const dialogVideo = '[role="dialog"] [data-lightbox-stage] video';
const dialogClose = '[role="dialog"] button[aria-label="Close"]';

export function assertHandoff(time: number, expected: number, paused: boolean) {
  const difference = Math.abs(time - expected);
  if (!paused || !Number.isFinite(difference) || difference > 0.5)
    throw new Error(`Expected the recording paused at ${expected}s ± 0.5s, got ${time}s, paused=${paused}`);
}

type LightboxKey = "Enter" | "Tab" | "Escape";

export function keyEvents(key: LightboxKey) {
  const windowsVirtualKeyCode = { Enter: 13, Tab: 9, Escape: 27 }[key];
  const fields = { key, code: key, windowsVirtualKeyCode };
  return [
    { type: "rawKeyDown", ...fields },
    ...(key === "Enter" ? [{ type: "char", ...fields, text: "\r" }] : []),
    { type: "keyUp", ...fields },
  ];
}

async function pressKey(page: Page, key: LightboxKey) {
  for (const event of keyEvents(key)) await page.send("Input.dispatchKeyEvent", event);
}

async function pressButton(page: Page, expression: string, action: "click" | "touch") {
  const point = await page.eval<Point>(`(() => {
    const rect = ${expression}.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  await press(page, point, point, action);
}

async function openLightbox(page: Page, action: Check["action"]) {
  if (action === "click") {
    await page.eval("window.__seek.seeked = false; window.__seek.video.currentTime = 5");
    await page.waitFor("window.__seek.seeked && !window.__seek.video.seeking", "the inline seek to five seconds", 5000);
  }
  const { time, paused } = await page.eval<{ time: number; paused: boolean }>(`(async () => {
    const state = window.__seek;
    const inline = state.inline = state.video;
    const opener = state.opener = inline.parentElement.querySelector('button[data-lightbox-recording]');
    if (!opener) throw new Error('Missing Enlarge recording button');
    opener.scrollIntoView({ block: 'center', behavior: 'instant' });
    await ${frames};
    return { time: inline.currentTime, paused: inline.paused };
  })()`);
  assertHandoff(time, action === "click" ? 5 : 0, paused);
  if (action === "keyboard") {
    await page.eval("window.__seek.opener.focus()");
    await pressKey(page, "Enter");
  } else {
    await pressButton(page, "window.__seek.opener", action === "touch" ? "touch" : "click");
  }
  await page.waitFor(
    `(() => {
      const video = document.querySelector('${dialogVideo}');
      return video && video.readyState >= 1 && Number.isFinite(video.duration) && !video.seeking;
    })()`,
    "lightbox recording metadata",
  );
  await page.eval(frames);
  const large = await page.eval<{ time: number; paused: boolean }>(`(() => {
    const video = window.__seek.video = document.querySelector('${dialogVideo}');
    return { time: video.currentTime, paused: video.paused };
  })()`);
  assertHandoff(large.time, time, large.paused);
}

async function waitForHandoff(page: Page, lastTime: number) {
  await page.waitFor(
    "!window.__seek.video.isConnected && !window.__seek.inline.seeking && document.activeElement === window.__seek.opener",
    "the lightbox to close and return focus to Enlarge recording",
    5000,
  );
  const inline = await page.eval<{ time: number; duration: number; paused: boolean }>(`(() => {
    const { inline } = window.__seek;
    if (!inline.isConnected || inline.error) throw new Error('The inline recording is no longer available');
    return { time: inline.currentTime, duration: inline.duration, paused: inline.paused };
  })()`);
  assertHandoff(inline.time, lastTime, inline.paused);
  return inline;
}

async function checkKeyboard(page: Page) {
  await page.waitFor(
    `document.activeElement === document.querySelector('${dialogClose}')`,
    "focus on the lightbox Close button",
    5000,
  );
  await pressKey(page, "Tab");
  await page.waitFor("document.activeElement === window.__seek.video", "Tab to focus the lightbox recording", 5000);
  await pressKey(page, "Escape");
  const inline = await waitForHandoff(page, 0);
  return measuredTime(inline.time, inline.duration);
}

async function prepare(page: Page, { view, action, lightbox }: Check) {
  const scope = view === "writeup" ? '[data-reading-section="overview"]' : '[data-reading-doc="doc.md"]';
  const selector = `document.querySelector('[data-reading-scroll] ${scope} video')`;
  await page.waitFor(selector, `the ${view} recording`);
  await page.eval(`(() => {
    const video = ${selector};
    const describe = node => node && node.localName + (node.id ? '#' + node.id : '') +
      [...node.classList].map(name => '.' + name).join('');
    const events = [];
    const state = window.__seek = { video, describe, events };
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'mousedown', 'mouseup', 'click']) {
      document.addEventListener(type, e => {
        events.push([type, e.pointerType, describe(e.target), e.clientX, e.clientY]);
        if (type === 'pointerdown' && e.target === state.blocker) state.blocked = true;
      }, { capture: true, passive: true });
    }
    for (const type of ['play', 'playing', 'pause', 'seeking', 'seeked', 'timeupdate', 'ended', 'error']) {
      document.addEventListener(type, e => {
        if (e.target !== state.video) return;
        events.push([type, state.video.currentTime]);
        if (type === 'seeked') state.seeked = true;
      }, true);
    }
  })()`);
  await page.waitFor(
    "window.__seek.video.error || (window.__seek.video.readyState >= 1 && Number.isFinite(window.__seek.video.duration))",
    "recording metadata",
  );
  await page.eval(`(async () => {
    const { video } = window.__seek;
    if (video.error) throw new Error(video.error.message || 'Media error ' + video.error.code);
    await document.fonts.ready;
    video.scrollIntoView({ block: 'center', behavior: 'instant' });
    await ${frames};
  })()`);
  if (lightbox) await openLightbox(page, action);
  if (action === "playing") {
    const result = await page.send("Runtime.evaluate", {
      expression: "window.__seek.video.play()",
      userGesture: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) throw new Error("Could not start playback");
    await page.waitFor("!window.__seek.video.paused && window.__seek.video.currentTime > 0", "playback", 5000);
  }
}

async function revealControls(page: Page) {
  const point = await page.eval<Point>(`(() => {
    const rect = window.__seek.video.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 4 };
  })()`);
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  await page.eval(frames);
  return point;
}

async function tap(page: Page, point: Point) {
  await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

// A faded-out controls panel can still have a layout box.
async function timelineVisible(page: Page, nodeId: number) {
  const { object } = (await page.send("DOM.resolveNode", { nodeId })) as { object: { objectId: string } };
  const { result } = (await page.send("Runtime.callFunctionOn", {
    objectId: object.objectId,
    functionDeclaration:
      "function() { return this.checkVisibility({ opacityProperty: true, visibilityProperty: true }); }",
    returnByValue: true,
  })) as { result: { value?: boolean } };
  if (typeof result.value !== "boolean") throw new Error("Could not check time bar visibility");
  return result.value;
}

async function timelineBox(page: Page, lightbox: boolean, revealAt?: Point): Promise<Quad> {
  const { root } = (await page.send("DOM.getDocument", { depth: -1, pierce: true })) as { root: DomNode };
  let videoId: number | undefined;
  if (lightbox) {
    const video = await page.send("DOM.querySelector", { nodeId: root.nodeId, selector: dialogVideo });
    videoId = video.nodeId as number;
    if (!videoId) throw new Error("Missing lightbox recording");
  }
  const ids = timelineNodeIds(root, videoId);
  const [nodeId] = ids;
  if (ids.length > 1) throw new Error(`Expected one native time bar, found ${ids.length}`);
  if (revealAt && (nodeId === undefined || !(await timelineVisible(page, nodeId)))) {
    // A first tap above the play button may reveal a new set of native controls.
    await tap(page, revealAt);
    await page.eval(frames);
    return timelineBox(page, lightbox);
  }
  if (nodeId === undefined) throw new Error("No native time bar in the user-agent shadow tree");
  const { model } = (await page.send("DOM.getBoxModel", { nodeId })) as { model: { content: Quad } };
  return model.content;
}

async function press(page: Page, start: Point, end: Point, action: SeekCheck["action"]) {
  if (action === "touch") return tap(page, start);
  const mouse = (type: string, point: Point, buttons: number) =>
    page.send("Input.dispatchMouseEvent", { type, ...point, button: "left", buttons, clickCount: 1 });
  await mouse("mousePressed", start, 1);
  if (action === "drag") {
    for (let step = 1; step <= 10; step++) {
      const x = start.x + ((end.x - start.x) * step) / 10;
      await mouse("mouseMoved", { x, y: start.y }, 1);
    }
  }
  await mouse("mouseReleased", end, 0);
}

interface Playback {
  time: number;
  duration: number;
  paused: boolean;
  blocked: boolean;
}

export function measuredTime(time: number, duration: number) {
  if (!Number.isFinite(time) || !Number.isFinite(duration) || duration <= 0)
    throw new Error("The recording has no valid playback time or duration");
  return `${time.toFixed(2)}/${duration.toFixed(2)}`;
}

export function assertPlayback(action: SeekCheck["action"], target: number, { time, duration, paused, blocked }: Playback) {
  const measured = measuredTime(time, duration);
  if (action === "blocked") {
    if (time !== 0)
      throw new Error(`Time moved to ${measured}. The press bypassed hit testing, so the other checks prove nothing.`);
    if (!blocked) throw new Error("The overlay did not receive the press");
  } else if (action === "playing") {
    if (paused || time < duration * (target - 0.1))
      throw new Error(`Expected playback at or past 65%, got ${measured}, paused=${paused}`);
  } else if (!withinTarget(time, duration, target, 0.1) || (action !== "drag" && !paused)) {
    throw new Error(`Expected ${target * 100}% ± 10%, got ${measured}, paused=${paused}`);
  }
  return measured;
}

async function seek(page: Page, check: SeekCheck) {
  const { action, target, lightbox = false } = check;
  const point = await revealControls(page);
  const box = await timelineBox(page, lightbox, action === "touch" ? point : undefined);
  const end = pressPoint(box, target);
  const start = action === "drag" ? pressPoint(box, 0.2) : end;
  await page.eval(`(() => {
    const state = window.__seek;
    const { video } = state;
    if (${action === "blocked"}) {
      const rect = video.getBoundingClientRect();
      const blocker = state.blocker = document.createElement('div');
      blocker.id = 'press-blocker';
      Object.assign(blocker.style, {
        position: 'fixed', left: rect.left + 'px', top: rect.bottom - 80 + 'px',
        width: rect.width + 'px', height: '80px', background: 'transparent', zIndex: '2147483647'
      });
      document.body.append(blocker);
    }
    state.box = ${JSON.stringify(box)};
    state.hit = state.describe(document.elementFromPoint(${start.x}, ${start.y}));
    state.seeked = false;
    if (${!lightbox && action !== "playing"} && (!video.paused || video.currentTime !== 0))
      throw new Error('Expected the recording paused at zero before the press');
  })()`);
  await press(page, start, end, action);
  // A paused, intercepted press never fires seeked. Require an unchanged time across several frames.
  await page.waitFor(
    `(() => {
      const state = window.__seek;
      const { video } = state;
      if (!video.seeking && state.seeked) return true;
      if (video.seeking || video.currentTime !== state.lastTime) {
        state.lastTime = video.currentTime;
        state.since = performance.now();
        return false;
      }
      return performance.now() - state.since >= 250;
    })()`,
    "the recording to finish seeking",
    5000,
  );
  const playback = await page.eval<Playback>(`(() => {
    const { video, blocked } = window.__seek;
    if (!video.isConnected || video.error) throw new Error('The recording is no longer available');
    return { time: video.currentTime, duration: video.duration, paused: video.paused, blocked: !!blocked };
  })()`);
  const measured = assertPlayback(action, target, playback);
  if (lightbox && action === "click") {
    // After a press on the native controls, Chrome never sends Escape to the page.
    // Click Close here and cover Escape in the keyboard check.
    await pressButton(page, `document.querySelector('${dialogClose}')`, "click");
    await waitForHandoff(page, playback.time);
  }
  return measured;
}

function reason(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "Unknown error";
}

async function runCheck(browser: Browser, check: Check, path: string) {
  // Start each check with only the sign-in cookies, even after playing the same recording.
  const context = await browser.freshContext();
  try {
    const page = await browser.newPage(check.action === "touch" ? PHONE : LAPTOP, context);
    await page.goto(browser.origin + path);
    try {
      await prepare(page, check);
      return check.action === "keyboard" ? await checkKeyboard(page) : await seek(page, check);
    } catch (error) {
      const details = await page
        .eval(`(() => {
          const { hit, box, events, video } = window.__seek ?? {};
          return { hit, box, events, time: video?.currentTime, duration: video?.duration, paused: video?.paused };
        })()`)
        .catch(() => undefined);
      throw new Error(`${reason(error)} ${JSON.stringify(details ?? {})}`);
    } finally {
      if (check.action === "blocked") await page.eval("window.__seek?.blocker?.remove()");
    }
  } finally {
    await browser.disposeContext(context);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(entry)) throw new Error("The CLI is not built. Run pnpm build first (pnpm test:media-seek does).");
  const ffmpeg = findFfmpeg();
  const sealed = createSealedLifecycle("media-seek");
  sealed.setKeep(options.keep);
  let failure: Error | undefined;
  try {
    const { sealedRoot, env } = sealed.createRoot(tmpdir(), IDENTITY);
    const server = await sealed.startServer(entry, sealedRoot, env, "00000000-0000-4000-8000-000000000493");
    const { browser, desktop } = await sealed.signIn(entry, sealedRoot, env, server, options.chromium, LAPTOP, true);
    await desktop.send("Page.navigate", { url: "about:blank" });
    const paths = await seed(sealed, sealedRoot, env, ffmpeg, server.cli);
    let failed = 0;
    for (const check of checks) {
      try {
        const measured = await runCheck(browser, check, paths[check.view]);
        console.log(`ok ${check.name} ${measured}`);
      } catch (error) {
        console.error(`FAIL ${check.name}: ${reason(error)}`);
        failed++;
      }
    }
    browser.check();
    await browser.close();
    if (failed) failure = new Error(`${failed} of ${checks.length} checks failed`);
  } catch (error) {
    failure = new Error(reason(error));
  } finally {
    sealed.finish(failure);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch((error: unknown) => {
    console.error(`media-seek: ${reason(error)}`);
    process.exitCode = 1;
  });
}
