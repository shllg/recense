import type { ColorScheme, Page } from "./browser.ts";

export const LIGHT_VIEWS: ReadonlySet<string> = new Set([
  "review-desktop", "review-phone", "inbox-phone", "doc-desktop", "inbox-machines-desktop",
]);

export function assertLightShots(shots: Readonly<Record<string, Buffer>>): void {
  const problems: string[] = [];
  const lightSuffix = "-light.png";
  for (const view of LIGHT_VIEWS) {
    for (const name of [`${view}.png`, `${view}${lightSuffix}`]) {
      if (!Object.hasOwn(shots, name)) problems.push(`missing ${name}`);
    }
  }
  for (const name of Object.keys(shots)) {
    if (name.endsWith(lightSuffix) && !LIGHT_VIEWS.has(name.slice(0, -lightSuffix.length))) {
      problems.push(`unexpected ${name}`);
    }
  }
  if (problems.length) throw new Error(`Invalid screenshot set: ${problems.join(", ")}`);
}

async function settleScheme(page: Page, view: string, scheme: ColorScheme): Promise<void> {
  await page.colorScheme(scheme);
  await page.waitFor(`matchMedia("(prefers-color-scheme: ${scheme})").matches`, `${view} to match ${scheme}`);
  await page.waitFor(
    "!document.getAnimations().some(animation => animation.playState === 'running' && " +
      "Number.isFinite(animation.effect?.getComputedTiming().endTime))",
    `${view} theme animations to finish`,
  );
  await page.settleWorkers(`${view} diff workers`);
  await page.settle(`${view} in ${scheme}`);
}

export async function captureLightTwin(page: Page, view: string, shots: Record<string, Buffer>): Promise<void> {
  if (await page.eval<boolean>("document.documentElement.dataset.theme !== undefined")) {
    throw new Error(`Cannot capture ${view} in light mode: a stored theme overrides the emulated color scheme`);
  }
  await settleScheme(page, view, "light");
  shots[`${view}-light.png`] = await page.screenshot();
  await settleScheme(page, view, "dark");
}

export async function captureView(page: Page, view: string, shots: Record<string, Buffer>): Promise<void> {
  await page.settleWorkers(`${view} diff workers`);
  await page.settle(`${view} in dark`);
  shots[`${view}.png`] = await page.screenshot();
  if (LIGHT_VIEWS.has(view)) await captureLightTwin(page, view, shots);
}
