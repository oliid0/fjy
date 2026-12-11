import { useEffect, useRef } from "react";

import { t } from "../i18n";

import { FactoryIcon } from "./FactoryIcon";
import cleaningIcon from "./xbh-toolbar-assets/eraser-thumb.svg";

import type { CSSProperties, PointerEvent } from "react";

/** EraserAllView: release at90 clears; incomplete/cancelled drags return in300ms.
 * Keep the drag captured while its popup and the canvas handle their own input. */
export const SlideToClear = ({ onClear }: { onClear: () => void }) => {
  const input = useRef<HTMLInputElement>(null);
  const frame = useRef(0);
  const drag = useRef<{ id: number; start: number; end: number } | undefined>(
    undefined,
  );

  const dragProgress = (event: PointerEvent<HTMLInputElement>) => {
    const active = drag.current;
    if (active?.id !== event.pointerId) {
      return;
    }
    const progress =
      (event.clientX - active.start) / (active.end - active.start);
    setProgress(Math.min(100, Math.max(0, progress * 100)));
  };
  const setProgress = (value: number) => {
    if (input.current) {
      input.current.value = String(value);
      input.current.parentElement?.style.setProperty(
        "--fc-clear-progress",
        String(value),
      );
    }
  };
  const stop = () => cancelAnimationFrame(frame.current);
  useEffect(() => stop, []);
  const reset = () => {
    drag.current = undefined;
    stop();
    const from = Number(input.current?.value || 0);
    const start = performance.now();
    const step = (now: number) => {
      const elapsed = Math.min(1, (now - start) / 300);
      setProgress(from * (1 - elapsed * elapsed));
      frame.current = elapsed < 1 ? requestAnimationFrame(step) : 0;
    };
    frame.current = requestAnimationFrame(step);
  };
  const release = () => {
    const accepted = Number(input.current?.value || 0) >= 90;
    reset();
    if (accepted) {
      onClear();
    }
  };
  return (
    <label
      className="fc-clear-slider"
      style={
        { "--fc-cleaning-icon": `url("${cleaningIcon}")` } as CSSProperties
      }
    >
      <FactoryIcon name="eraseDirection" />
      <span>{t("fcboard.slide_to_erase")}</span>
      <input
        ref={input}
        type="range"
        aria-label={t("fcboard.slide_to_clear_this_board")}
        min="0"
        max="100"
        defaultValue="0"
        style={{ touchAction: "none" }}
        onPointerDown={(event) => {
          if (drag.current || event.button !== 0) {
            return;
          }
          const field = event.currentTarget;
          const bounds = field.getBoundingClientRect();
          const thumbWidth = bounds.width * (38 / 156);
          const end = bounds.right - thumbWidth / 2;
          event.preventDefault();
          if (!bounds.width || event.clientX > bounds.left + thumbWidth) {
            return;
          }
          stop();
          field.focus({ preventScroll: true });
          field.setPointerCapture?.(event.pointerId);
          drag.current = { id: event.pointerId, start: event.clientX, end };
          setProgress(0);
        }}
        onPointerMove={dragProgress}
        onChange={(event) => setProgress(Number(event.currentTarget.value))}
        onPointerUp={(event) => {
          if (drag.current?.id === event.pointerId) {
            dragProgress(event);
            release();
          }
        }}
        onPointerCancel={reset}
        onLostPointerCapture={() => {
          if (drag.current) {
            reset();
          }
        }}
        onBlur={reset}
        onKeyUp={(event) => {
          if (["ArrowRight", "End", "Enter"].includes(event.key)) {
            release();
          }
        }}
      />
    </label>
  );
};
