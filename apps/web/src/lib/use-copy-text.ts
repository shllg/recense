import { useEffect, useRef, useState } from "react";
import { copyText } from "./clipboard.ts";

const COPIED_MS = 2000;
/** U+00A0 keeps repeated failure announcements distinct. */
const NBSP = String.fromCharCode(0xa0);

export function useCopyText(value: string, noun: "command" | "text") {
  const text = useRef<HTMLElement>(null);
  const timer = useRef<number>(undefined);
  const attempt = useRef(0);
  const [result, setResult] = useState<"idle" | "copied" | "failed">("idle");
  const [failures, setFailures] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      window.clearTimeout(timer.current);
    };
  }, []);
  const copy = () => {
    const currentAttempt = ++attempt.current;
    window.clearTimeout(timer.current);
    const isCurrent = () => alive.current && attempt.current === currentAttempt;
    const settle = (copied: boolean) => {
      if (!isCurrent()) return;
      if (copied) {
        setResult("copied");
        timer.current = window.setTimeout(() => setResult("idle"), COPIED_MS);
      } else {
        setResult("failed");
        setFailures((count) => count + 1);
      }
    };
    copyText(value, settle, () => (isCurrent() ? text.current : null));
  };
  const status =
    result === "failed"
      ? `Select and copy the ${noun}${failures % 2 === 0 ? NBSP : ""}`
      : result === "copied"
        ? `${noun === "command" ? "Command" : "Text"} copied`
        : "";
  return { text, copy, result, status };
}
