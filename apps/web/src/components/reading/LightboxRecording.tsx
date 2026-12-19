import { useLayoutEffect, useRef, useState } from "react";
import type { LightboxSubject } from "./screenshots.ts";

export function LightboxRecording({
  item,
  onError,
}: {
  item: Extract<LightboxSubject, { kind: "recording" }>;
  onError: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const start = useRef<{ time: number; playing: boolean } | null>(null);
  const [ratio, setRatio] = useState(16 / 10);
  const { player } = item;
  useLayoutEffect(() => {
    const large = video.current;
    if (!large) return;
    // Keyed by gallery index. StrictMode replays this effect after the inline player is already paused.
    start.current ??= { time: player.currentTime, playing: !player.paused && !player.ended };
    const { time, playing } = start.current;
    player.pause();
    let hasMetadata = false;
    const ready = () => {
      hasMetadata = true;
      if (large.videoWidth > 0 && large.videoHeight > 0) setRatio(large.videoWidth / large.videoHeight);
      large.currentTime = time;
      if (playing) void large.play().catch(() => {});
    };
    if (large.readyState >= 1) ready();
    else large.addEventListener("loadedmetadata", ready, { once: true });
    return () => {
      large.removeEventListener("loadedmetadata", ready);
      large.pause();
      if (hasMetadata && player.isConnected) player.currentTime = large.currentTime;
    };
  }, [player]);

  return (
    // biome-ignore lint/a11y/useMediaCaption: Review recordings provide a descriptive caption but no timed text track.
    <video
      ref={video}
      data-lightbox-subject
      src={item.src}
      aria-label={item.caption}
      controls
      playsInline
      preload="auto"
      onError={onError}
      className="absolute inset-0 m-auto"
      style={{ width: `min(100%, ${100 * ratio}cqh)`, aspectRatio: ratio }}
    />
  );
}
