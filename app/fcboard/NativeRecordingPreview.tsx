import { useEffect, useRef, useState } from "react";

import { t } from "@fcboard/fcboard/i18n";

import { nativeRecording } from "./nativeRecording";
import { timestamp } from "./recording";

export const NativeRecordingPreview = ({
  id,
  camera,
  screen,
  elapsed,
  paused,
}: {
  id: string;
  camera: boolean;
  screen?: () => Promise<Blob>;
  elapsed: number;
  paused: boolean;
}) => {
  const frame = useRef<HTMLDivElement>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const [image, setImage] = useState<string>();
  const [swapped, setSwapped] = useState(false);
  useEffect(() => {
    if (!screen) {
      return;
    }
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    let url = "";
    let shown: Blob | undefined;
    const update = async () => {
      try {
        if (!document.hidden && (!pausedRef.current || !shown)) {
          const blob = await screen();
          if (!closed && blob !== shown) {
            if (url) {
              URL.revokeObjectURL(url);
            }
            url = URL.createObjectURL(blob);
            shown = blob;
            setImage(url);
          }
        }
      } finally {
        if (!closed) {
          timer = setTimeout(() => void update().catch(() => {}), 1250);
        }
      }
    };
    void update().catch(() => {});
    return () => {
      closed = true;
      clearTimeout(timer);
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [screen]);
  useEffect(() => {
    const view = frame.current;
    if (!camera || !view) {
      return;
    }
    let raf = 0;
    let last = "";
    const position = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const rect = view.getBoundingClientRect();
        const owner = view
          .closest(".fc-recording-detail")
          ?.getBoundingClientRect();
        const visible =
          owner &&
          rect.height > 0 &&
          rect.width > 0 &&
          rect.top >= owner.top - 1 &&
          rect.bottom <= owner.bottom + 1 &&
          rect.left >= 0 &&
          rect.right <= innerWidth &&
          rect.top >= 0 &&
          rect.bottom <= innerHeight;
        const bounds = visible
          ? {
              x: rect.left,
              y: rect.top,
              width: rect.width,
              height: rect.height,
              viewport: innerWidth,
            }
          : undefined;
        const signature = JSON.stringify(bounds) || "hidden";
        if (signature === last) {
          return;
        }
        last = signature;
        void nativeRecording.preview({ id, bounds }).catch(() => {});
      });
    };
    const observer = new ResizeObserver(position);
    observer.observe(view);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    // Dragging a tool window changes its position without changing its size.
    const windowObserver = new MutationObserver(position);
    const owner = view.closest(".fc-recordings");
    if (owner) {
      windowObserver.observe(owner, { attributes: true });
    }
    const pair = view.parentElement;
    if (pair) {
      windowObserver.observe(pair, { attributeFilter: ["data-swapped"] });
    }
    position();
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      windowObserver.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      void nativeRecording.preview({ id }).catch(() => {});
    };
  }, [camera, id]);

  return (
    <div className="fc-recording-player fc-recording-live-camera">
      <div
        className="fc-recording-video-pair fc-recording-live-camera-view"
        data-swapped={swapped || undefined}
        data-combined={!!(screen && camera) || undefined}
      >
        {screen && image && (
          <img className="fc-recording-live-screen" src={image} alt="" />
        )}
        {camera && (
          <div className="fc-recording-live-native-surface" ref={frame} />
        )}
        {screen && camera && (
          <button
            type="button"
            className="fc-recording-swap"
            aria-label={t("fcboard.swap_recording_views")}
            onClick={() => setSwapped(!swapped)}
          />
        )}
      </div>
      <time data-paused={paused}>{timestamp(elapsed)}</time>
    </div>
  );
};
