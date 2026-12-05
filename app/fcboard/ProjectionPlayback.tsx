import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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

function ProjectionControls({
  api,
  fullscreen,
  bounds,
  onFullscreen,
  onDisconnect,
}: {
  api: FcboardImperativeAPI;
  fullscreen: boolean;
  bounds: ResourceWindowBounds;
  onFullscreen: () => void;
  onDisconnect: () => void;
}) {
  const { t } = useI18n();
  const controls = useRef<HTMLDivElement>(null);
  const windowBounds = useRef(bounds);
  const positionControls = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    windowBounds.current = bounds;
    positionControls.current?.();
  }, [bounds]);
  const [visible, setVisible] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const showing = useRef(true);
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
    const contains = ({
      clientX,
      clientY,
    }: {
      clientX: number;
      clientY: number;
    }) => {
      const { x, y, width, height } = windowBounds.current;
      return (
        fullscreen ||
        (clientX >= x &&
          clientX <= x + width &&
          clientY >= y &&
          clientY <= y + height)
      );
    };
    const position = () => {
      const boardBounds = board.getBoundingClientRect();
      const frame = fullscreen ? boardBounds : windowBounds.current;
      overlay.hidden =
        frame.x + frame.width < boardBounds.left ||
        frame.x > boardBounds.right ||
        frame.y + frame.height < boardBounds.top ||
        frame.y > boardBounds.bottom;
      const right = Math.min(
        boardBounds.right,
        Math.max(
          boardBounds.left + overlay.offsetWidth + 12,
          frame.x + frame.width,
        ),
      );
      const top = Math.max(
        boardBounds.top,
        Math.min(frame.y, boardBounds.bottom - overlay.offsetHeight - 12),
      );
      overlay.style.setProperty("--cast-right", `${innerWidth - right}px`);
      overlay.style.setProperty("--cast-top", `${top}px`);
    };
    const tap = () => {
      if (fullscreen && showing.current) {
        clearTimeout(timer.current);
        showing.current = false;
        setVisible(false);
      } else {
        reveal();
      }
    };
    const down = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0) {
        return;
      }
      if (
        event.target instanceof Element &&
        event.target.closest(".fc-projection__controls, .fc-unified-toolbar")
      ) {
        if (fullscreen || overlay.contains(event.target)) {
          reveal();
        }
        return;
      }
      if (
        event.target instanceof Element &&
        ((board.contains(event.target) &&
          (fullscreen ||
            event.target.matches(
              "canvas.interactive, .fcboard__canvas-wrapper",
            ))) ||
          event.target.matches(
            ".fc-projection-window .fc-resource-window-drag",
          )) &&
        contains(event)
      ) {
        pressed = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }
    };
    const up = (event: PointerEvent) => {
      if (pressed?.id !== event.pointerId) {
        return;
      }
      if (
        Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) <=
          TAP_SLOP &&
        contains(event)
      ) {
        tap();
      }
      pressed = undefined;
    };
    const move = (event: PointerEvent) => {
      if (
        pressed?.id === event.pointerId &&
        Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) >
          TAP_SLOP
      ) {
        pressed = undefined;
      }
    };
    const cancel = () => {
      pressed = undefined;
    };
    const nativeTap = (event: Event) => {
      const { owner, clientX, clientY } = (
        event as CustomEvent<{
          owner: string;
          clientX: number;
          clientY: number;
        }>
      ).detail;
      if (owner === api.id && contains({ clientX, clientY })) {
        tap();
      }
    };
    positionControls.current = position;
    const unsubscribe = api.onChange(position);
    position();
    if (fullscreen) {
      showing.current = false;
      setVisible(false);
      clearTimeout(timer.current);
    } else {
      reveal();
    }
    window.addEventListener("resize", position);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("fcboard:projection-tap", nativeTap);
    return () => {
      clearTimeout(timer.current);
      positionControls.current = undefined;
      unsubscribe();
      window.removeEventListener("resize", position);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("fcboard:projection-tap", nativeTap);
    };
  }, [api, fullscreen, reveal]);

  useLayoutEffect(() => {
    if (!fullscreen) {
      return;
    }
    const prior = api.getAppState().toolbarHidden;
    const board = document.querySelector(
      `.fcboard[data-fcboard-id="${CSS.escape(api.id)}"]`,
    );
    board?.classList.add("fc-projection-fullscreen");
    return () => {
      board?.classList.remove("fc-projection-fullscreen");
      api.updateScene({ appState: { toolbarHidden: prior } });
    };
  }, [api, fullscreen]);

  useLayoutEffect(() => {
    if (!fullscreen) {
      return;
    }
    const syncToolbar = () => {
      if (api.getAppState().toolbarHidden !== !visible) {
        api.updateScene({ appState: { toolbarHidden: !visible } });
      }
    };
    syncToolbar();
    return api.onChange(syncToolbar);
  }, [api, fullscreen, visible]);

  const fullscreenLabel = t(
    fullscreen ? "projection.restore" : "projection.fullscreen",
  );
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
        aria-label={fullscreenLabel}
        onClick={(event) => {
          event.currentTarget.blur();
          onFullscreen();
        }}
      >
        {fullscreen ? restoreIcon : fullscreenIcon}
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
  const movable = useSyncExternalStore(
    api.onChange,
    () => api.getAppState().activeTool.type === "selection",
  );
  const bounds = preview || frame.bounds;
  useLayoutEffect(() => {
    api.setSceneProjection?.({ bounds, video: projection.video, fullscreen });
  }, [api, bounds, projection, fullscreen]);
  useLayoutEffect(() => () => api.setSceneProjection?.(), [api]);
  return (
    <>
      <ProjectionControls
        api={api}
        bounds={bounds}
        fullscreen={fullscreen}
        onFullscreen={() => {
          setPreview(undefined);
          setFullscreen(!fullscreen);
        }}
        onDisconnect={projection.onDisconnect}
      />
      {!fullscreen && (
        <div
          className="fc-projection-window"
          data-movable={movable || undefined}
        >
          <ResourceWindow
            {...frame}
            title={title}
            minimumSize={{ width: 112, height: 64 }}
            resizeAspectRatio={frame.bounds.width / frame.bounds.height}
            onPreviewBounds={setPreview}
            dragIcon={<span aria-hidden="true" />}
          >
            {(drag) => movable && drag}
          </ResourceWindow>
        </div>
      )}
    </>
  );
};
