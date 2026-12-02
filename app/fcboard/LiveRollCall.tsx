import { registerPlugin } from "@capacitor/core";
import { t } from "@fcboard/fcboard/i18n";
import { useEffect, useRef, useState } from "react";

type Bounds = {
  x: number;
  y: number;
  width: number;
  height: number;
  viewport: number;
};
const camera = registerPlugin<{
  open(
    options: { session: string; bounds: Bounds } & Record<string, unknown>,
  ): Promise<{ image?: string; x?: number; y?: number }>;
  resize(options: { session: string; bounds: Bounds }): Promise<void>;
  close(options: { session: string }): Promise<void>;
}>("LiveRollCall");

export const LiveRollCall = ({ leave }: { leave: () => void }) => {
  const stage = useRef<HTMLDivElement>(null);
  const [portrait, setPortrait] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const element = stage.current;
    if (!element || portrait || error) {
      return;
    }
    const session = crypto.randomUUID();
    let active = true;
    const bounds = () => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height, viewport: window.innerWidth };
    };
    void camera
      .open({
        session,
        bounds: bounds(),
        denied: t("fcboard.live_camera_permission"),
        unavailable: t("fcboard.live_camera_unavailable"),
        start: t("fcboard.live_camera_start"),
        stop: t("fcboard.live_camera_stop"),
        waiting: t("fcboard.live_camera_waiting"),
      })
      .then(({ image, x, y }) => {
        if (active) {
          if (image) {
            const area = element.getBoundingClientRect();
            element.style.setProperty(
              "--face-x",
              `${((x ?? 0.5) - 0.5) * area.width}px`,
            );
            element.style.setProperty(
              "--face-y",
              `${((y ?? 0.5) - 0.5) * area.height}px`,
            );
            setPortrait(image);
          } else {
            leave();
          }
        }
      })
      .catch((failure) => {
        if (active) {
          setError(
            failure instanceof Error ? failure.message : String(failure),
          );
        }
      });
    const resize = new ResizeObserver(() => {
      if (active) {
        void camera.resize({ session, bounds: bounds() }).catch(() => {});
      }
    });
    resize.observe(element);
    const visibility = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) {
        leave();
      }
    });
    visibility.observe(element);
    const hide = () => {
      if (document.hidden) {
        leave();
      }
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    return () => {
      active = false;
      resize.disconnect();
      visibility.disconnect();
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
      void camera.close({ session }).catch(() => {});
    };
  }, [portrait, error, leave]);
  return (
    <div ref={stage} className="fc-rollcall-stage fc-rollcall-camera">
      {portrait && (
        <img src={portrait} alt={t("fcboard.live_camera_selected")} />
      )}
      {error && <p role="alert">{error}</p>}
      {(portrait || error) && (
        <button
          type="button"
          onClick={() => {
            setPortrait("");
            setError("");
          }}
        >
          {t("fcboard.live_camera_again")}
        </button>
      )}
    </div>
  );
};
