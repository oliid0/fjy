import { useRef, useState } from "react";
import IconButton from "@mui/material/IconButton";
import Tooltip from "@mui/material/Tooltip";
import { t } from "@fcboard/fcboard/i18n";

import { SiriSheet } from "./voiceorbs/SiriSheet";

export const VoiceOrb = ({
  state,
  onStop,
  caption,
  status,
  overlay,
  hidden = false,
}: {
  state: "listening" | "thinking" | "speaking" | "paused";
  onStop: () => void;
  caption?: string;
  status?: string;
  hidden?: boolean;
  overlay?: { move(dx: number, dy: number, dock: boolean): void };
}) => {
  const [position, setPosition] = useState<{ right: number; bottom: number }>();
  const pointer = useRef<
    | {
        id: number;
        x: number;
        y: number;
        right: number;
        bottom: number;
        dragged: boolean;
      }
    | undefined
  >(undefined);
  const suppressClick = useRef(false);
  return (
    <>
      {(caption || status) && (
        <div className="fc-voice-caption" role="status">
          <span title={caption}>{caption}</span>
          <small>{status}</small>
        </div>
      )}
      {!hidden && (
        <Tooltip
          title={t(
            state === "paused" ? "fcboard.listening" : "fcboard.stop_listening",
          )}
        >
          <IconButton
            className="fc-voice-orb"
            data-state={state}
            aria-label={t(
              state === "paused"
                ? "fcboard.listening"
                : "fcboard.stop_listening",
            )}
            aria-pressed={state !== "paused"}
            onClick={() => {
              if (!suppressClick.current) {
                onStop();
              }
              suppressClick.current = false;
            }}
            onPointerDown={(event) => {
              event.stopPropagation();
              if (!event.isPrimary || event.button !== 0) {
                return;
              }
              const rect = event.currentTarget.getBoundingClientRect();
              suppressClick.current = false;
              pointer.current = {
                id: event.pointerId,
                x: event.screenX,
                y: event.screenY,
                right: innerWidth - rect.right,
                bottom: innerHeight - rect.bottom,
                dragged: false,
              };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const drag = pointer.current;
              if (!drag || drag.id !== event.pointerId) {
                return;
              }
              const dx = event.screenX - drag.x;
              const dy = event.screenY - drag.y;
              if (!drag.dragged && Math.hypot(dx, dy) < 5) {
                return;
              }
              drag.dragged = true;
              suppressClick.current = true;
              if (overlay) {
                overlay.move(dx, dy, false);
              } else {
                setPosition({
                  right: Math.max(
                    0,
                    Math.min(innerWidth - 64, drag.right - dx),
                  ),
                  bottom: Math.max(
                    0,
                    Math.min(innerHeight - 64, drag.bottom - dy),
                  ),
                });
              }
            }}
            onLostPointerCapture={(event) => {
              const drag = pointer.current;
              if (drag?.id !== event.pointerId) {
                return;
              }
              pointer.current = undefined;
              if (!drag.dragged) {
                return;
              }
              if (overlay) {
                overlay.move(0, 0, true);
              } else {
                setPosition(
                  (previous) =>
                    previous && {
                      ...previous,
                      right:
                        previous.right > (innerWidth - 64) / 2
                          ? innerWidth - 64
                          : 0,
                    },
                );
              }
            }}
            style={
              overlay
                ? { inset: 0 }
                : position && {
                    right: `min(${position.right}px, calc(100vw - 64px))`,
                    bottom: `min(${position.bottom}px, calc(100vh - 64px))`,
                  }
            }
            sx={{
              padding: 0,
              touchAction: "none",
              position: "fixed",
              width: 64,
              height: 64,
              color: "#fff",
              zIndex: 36,
            }}
          >
            <SiriSheet
              state={state === "paused" ? "disabled" : state}
              size={64}
            />
          </IconButton>
        </Tooltip>
      )}
    </>
  );
};
