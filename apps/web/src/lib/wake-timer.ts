import { useEffect, useRef } from "react";

/** The longest delay setTimeout takes; a later wake time is reached in several steps. */
const MAX_DELAY_MS = 2 ** 31 - 1;
/** Past the wake time, so a server that compares with its own clock no longer lists the review as snoozed. */
const SLACK_MS = 500;

/**
 * Calls `onWake` with the wake times that have passed, once the earliest future one arrives. The
 * server ends a timed snooze on read and sends no event, so a page left open must ask again itself.
 * Times that are null or already past schedule nothing.
 */
export function useWakeTimer(times: readonly (string | null | undefined)[], onWake: (passed: string[]) => void) {
  const latest = useRef(onWake);
  latest.current = onWake;
  const key = times.join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` represents the contents of `times`.
  useEffect(() => {
    const now = Date.now();
    const entries = times.flatMap((time) => (time ? [{ time, at: Date.parse(time) }] : []));
    let pending = entries.filter(({ at }) => at > now - SLACK_MS);
    if (!pending.length) return;
    let timer: ReturnType<typeof setTimeout>;
    function arm() {
      if (!pending.length) return;
      const next = Math.min(...pending.map(({ at }) => at));
      timer = setTimeout(() => check(false), Math.min(Math.max(next - Date.now(), 0) + SLACK_MS, MAX_DELAY_MS));
    }
    function check(resumed: boolean) {
      clearTimeout(timer);
      const arrived = Date.now();
      const due = pending.filter(({ at }) => at <= arrived);
      if (due.length) {
        pending = pending.filter(({ at }) => at > arrived);
        const passed = resumed ? due : entries.filter(({ at }) => at <= arrived);
        latest.current(passed.map(({ time }) => time));
      }
      arm();
    }
    const resume = () => check(true);
    const visibility = () => {
      if (document.visibilityState === "visible") resume();
    };
    arm();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pageshow", resume);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pageshow", resume);
    };
  }, [key]);
}
