import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { CloseIcon, fullscreenIcon } from "@fcboard/fcboard/components/icons";
import { ResourceWindow } from "@fcboard/fcboard/components/ResourceWindow";
import { useI18n } from "@fcboard/fcboard/i18n";

import type { ResourceWindowBounds } from "@fcboard/fcboard/components/ResourceWindow";
import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import type { ComponentProps } from "react";

import type { ProjectionWindow } from "./toolWindows";

const restoreIcon = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M4 9h5V4m6 0v5h5M4 15h5v5m11-5h-5v5" />
  </svg>
);

const CONTROLS_TIMEOUT = 3000;
const TAP_SLOP = 10;

function FullscreenProjectionControls({
  api,
  onRestore,
  onDisconnect,
}: {
  api: FcboardImperativeAPI;
  onRestore: () => void;
  onDisconnect: () => void;
}) {
  const { t } = useI18n();
  const controls = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const showing = useRef(false);
  const reveal = useCallback(() => {
    showing.current = true;
    setVisible(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      showing.current = false;
      setVisible(false);
    }, CONTROLS_TIMEOUT);
  }, []);

  useLayoutEffect(() => {
    const board = document.querySelector(
      `.fcboard[data-fcboard-id="${CSS.escape(api.id)}"]`,
    );
    const overlay = controls.current;
    if (!board || !overlay) {
      return;
    }
    let pressed: { id: number; x: number; y: number } | undefined;
    const position = () => {
      const frame = board.getBoundingClientRect();
      overlay.style.setProperty(
        "--cast-right",
        `${innerWidth - frame.right}px`,
      );
      overlay.style.setProperty("--cast-top", `${frame.top}px`);
    };
    const tap = () => {
      if (showing.current) {
        clearTimeout(timer.current);
        showing.current = false;
        setVisible(false);
      } else {
        reveal();
      }
    };
    const down = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) {
        return;
      }
      if (
        event.target.closest(".fc-projection__controls, .fc-unified-toolbar")
      ) {
        reveal();
      } else if (board.contains(event.target)) {
        pressed = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }
    };
    const up = (event: PointerEvent) => {
      if (pressed?.id !== event.pointerId) {
        return;
      }
      if (
        Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) <=
        TAP_SLOP
      ) {
        tap();
      }
      pressed = undefined;
    };
    const cancel = () => {
      pressed = undefined;
    };
    const nativeTap = (event: Event) => {
      if ((event as CustomEvent<{ owner: string }>).detail.owner === api.id) {
        tap();
      }
    };
    position();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(position);
    observer?.observe(board);
    window.addEventListener("resize", position);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("fcboard:projection-tap", nativeTap);
    return () => {
      clearTimeout(timer.current);
      observer?.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("fcboard:projection-tap", nativeTap);
    };
  }, [api, reveal]);

  useLayoutEffect(() => {
    const prior = api.getAppState().toolbarHidden;
    const board = document.querySelector(
      `.fcboard[data-fcboard-id="${CSS.escape(api.id)}"]`,
    );
    board?.classList.add("fc-projection-fullscreen");
    return () => {
      board?.classList.remove("fc-projection-fullscreen");
      api.updateScene({ appState: { toolbarHidden: prior } });
    };
  }, [api]);

  useLayoutEffect(() => {
    const syncToolbar = () => {
      if (api.getAppState().toolbarHidden !== !visible) {
        api.updateScene({ appState: { toolbarHidden: !visible } });
      }
    };
    syncToolbar();
    return api.onChange(syncToolbar);
  }, [api, visible]);

  const disconnectLabel = t("projection.disconnect");
  return (
    <div
      ref={controls}
      className={
        visible
          ? "fc-projection__controls fc-projection__controls--visible"
          : "fc-projection__controls"
      }
    >
      <button
        type="button"
        aria-label={t("projection.restore")}
        onClick={(event) => {
          event.currentTarget.blur();
          onRestore();
        }}
      >
        {restoreIcon}
      </button>
      <button type="button" aria-label={disconnectLabel} onClick={onDisconnect}>
        {CloseIcon}
      </button>
    </div>
  );
}

export const ProjectionPlayback = ({
  api,
  projection,
  frame,
  title,
}: {
  api: FcboardImperativeAPI;
  projection: ProjectionWindow;
  frame: Pick<
    ComponentProps<typeof ResourceWindow>,
    "bounds" | "viewport" | "onCommit" | "onClose"
  >;
  title: string;
}) => {
  const [fullscreen, setFullscreen] = useState(false);
  const [preview, setPreview] = useState<ResourceWindowBounds>();
  const { t } = useI18n();
  const bounds = preview || frame.bounds;
  const video = projection.video;
  useLayoutEffect(() => {
    api.setSceneProjection?.({ bounds, video, fullscreen });
  }, [api, bounds, video, fullscreen]);
  useLayoutEffect(() => () => api.setSceneProjection?.(), [api]);

  if (fullscreen) {
    return (
      <FullscreenProjectionControls
        api={api}
        onRestore={() => setFullscreen(false)}
        onDisconnect={projection.onDisconnect}
      />
    );
  }
  return (
    <div className="fc-projection-window">
      <ResourceWindow
        {...frame}
        title={title}
        minimumSize={{ width: 112, height: 64 }}
        resizeAspectRatio={frame.bounds.width / frame.bounds.height}
        onPreviewBounds={setPreview}
        onClose={projection.onDisconnect}
        closeLabel={t("projection.disconnect")}
        dragToClose
        dragIcon={CloseIcon}
      >
        {(close) => (
          <div className="fc-projection__controls fc-projection__controls--windowed">
            <button
              type="button"
              aria-label={t("projection.fullscreen")}
              onClick={() => {
                setPreview(undefined);
                setFullscreen(true);
              }}
            >
              {fullscreenIcon}
            </button>
            {close}
          </div>
        )}
      </ResourceWindow>
    </div>
  );
};
