import { useLayoutEffect, useRef, useState } from "react";
import { type LightboxSubject, reportLightboxError } from "./screenshots.ts";

function playbackState({ muted, volume, playbackRate, currentTime }: HTMLVideoElement) {
  return { muted, volume, playbackRate, currentTime };
}

export function LightboxRecording({
  item,
  onError,
}: {
  item: Extract<LightboxSubject, { kind: "recording" }>;
  onError: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const start = useRef<{ state: ReturnType<typeof playbackState>; playing: boolean } | null>(null);
  const [ratio, setRatio] = useState(16 / 10);
  const { player } = item;
  useLayoutEffect(() => {
    const large = video.current;
    if (!large) return;
    // Keyed by gallery index. StrictMode replays this effect after the inline player is already paused.
    start.current ??= { state: playbackState(player), playing: !player.paused && !player.ended };
    const { state, playing } = start.current;
    player.pause();
    let hasMetadata = false;
    const ready = () => {
      hasMetadata = true;
      if (large.videoWidth > 0 && large.videoHeight > 0) setRatio(large.videoWidth / large.videoHeight);
      Object.assign(large, state);
      if (playing) void large.play().catch(() => {});
    };
    if (large.readyState >= 1) ready();
    else large.addEventListener("loadedmetadata", ready, { once: true });
    return () => {
      large.removeEventListener("loadedmetadata", ready);
      large.pause();
      if (hasMetadata && player.isConnected) Object.assign(player, playbackState(large));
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
      onError={(event) => {
        reportLightboxError(player, event.currentTarget);
        onError();
      }}
      className="absolute inset-0 m-auto"
      style={{ width: `min(100%, ${100 * ratio}cqh)`, aspectRatio: ratio }}
    />
  );
}
