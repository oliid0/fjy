import { useEffect, useRef } from "react";

import { nativeRecording } from "./nativeRecording";
import { timestamp } from "./recording";

export const NativeRecordingPreview = ({
  id,
  elapsed,
  paused,
}: {
  id: string;
  elapsed: number;
  paused: boolean;
}) => {
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const view = frame.current!;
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
    const owner = view.closest(".fc-media-panel");
    if (owner) {
      windowObserver.observe(owner, { attributes: true });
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
  }, [id]);

  return (
    <div className="fc-recording-player fc-recording-live-camera">
      <div ref={frame} className="fc-recording-live-camera-view" />
      <time data-paused={paused}>{timestamp(elapsed)}</time>
    </div>
  );
};
