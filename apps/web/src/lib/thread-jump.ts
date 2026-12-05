import { useRouter } from "@tanstack/react-router";
import { useCallback, useSyncExternalStore } from "react";

function useHashSnapshot<T>(select: (hash: string) => T) {
  const router = useRouter({ warn: false });
  const subscribe = useCallback(
    (notify: () => void) => router?.subscribe("onResolved", notify) ?? (() => {}),
    [router],
  );
  return useSyncExternalStore(subscribe, () => select(router?.state.location.hash ?? ""));
}

export function useThreadJump(id: string) {
  return useHashSnapshot((hash) => hash === id);
}

export function useBlockJump() {
  return useHashSnapshot((hash) => (hash.startsWith("block-") ? hash.slice(6) : undefined));
}

export function useTopicJump() {
  return useHashSnapshot((hash) => (hash.startsWith("topic-") ? hash.slice(6) : undefined));
}
