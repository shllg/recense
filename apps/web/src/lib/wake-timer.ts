import { useEffect, useRef } from "react";

/** The longest delay setTimeout takes; a later wake time is reached in several steps. */
const MAX_DELAY_MS = 2 ** 31 - 1;
/** Past the wake time, so a server that compares with its own clock no longer lists the review as snoozed. */
const SLACK_MS = 500;

const resumes = new Set<() => void>();
function resumeAll() {
  for (const resume of resumes) resume();
}
function onVisibilityChange() {
  if (document.visibilityState === "visible") resumeAll();
}
function subscribeResume(resume: () => void) {
  if (!resumes.size) {
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pageshow", resumeAll);
  }
  resumes.add(resume);
  return () => {
    resumes.delete(resume);
    if (!resumes.size) {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pageshow", resumeAll);
    }
  };
}

/**
 * Timed snoozes and approval windows end without an event. Query deadlines are computed on
 * receipt and may already be due when the last page commits or a cached page is restored.
 */
export function useWakeTimer(
  times: readonly (string | null | undefined)[],
  onWake: (passed: string[]) => void,
  source: "review" | "query" = "review",
) {
  const latest = useRef(onWake);
  latest.current = onWake;
  const reported = useRef(new Set<string>());
  const key = times.join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` represents the contents of `times`.
  useEffect(() => {
    const now = Date.now();
    const entries = times.flatMap((time) => (time ? [{ time, at: Date.parse(time) }] : []));
    let pending = entries.filter(({ time, at }) =>
      source === "query" ? Number.isFinite(at) && !reported.current.has(time) : at > now - SLACK_MS,
    );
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
        if (source === "query") for (const { time } of due) reported.current.add(time);
        const passed = resumed || source === "query" ? due : entries.filter(({ at }) => at <= arrived);
        latest.current(passed.map(({ time }) => time));
      }
      arm();
    }
    if (source === "query") check(false);
    else arm();
    if (!pending.length) return;
    const unsubscribe = subscribeResume(() => check(true));
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [key, source]);
}
