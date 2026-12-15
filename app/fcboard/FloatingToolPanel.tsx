import { useLayoutEffect, useRef, useState } from "react";
import { t } from "@fcboard/fcboard/i18n";
import { CloseIcon, fullscreenIcon } from "@fcboard/fcboard/components/icons";
import { FactoryWebResizeIcon } from "@fcboard/fcboard/components/FactoryWebIcon";

import { raiseTool } from "./toolWindows";
import { MaterialPanel } from "./MaterialPanel";
import "./MediaPanel.scss";

import type { PointerEvent, ReactNode } from "react";

export const FloatingToolPanel = ({
  title,
  width,
  height,
  children,
  visible = true,
  onClose,
  className,
  headerActions,
  leadingActions,
  titleContent,
}: {
  title: string;
  width: number;
  height?: number;
  children: ReactNode;
  visible?: boolean;
  onClose: () => void;
  className?: string;
  headerActions?: ReactNode;
  leadingActions?: ReactNode;
  titleContent?: ReactNode;
}) => {
  const panel = useRef<HTMLElement>(null);
  const [full, setFull] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number }>();
  const viewportHeight = "var(--fc-viewport-height, 100vh)";
  const availableHeight = `calc(${viewportHeight} - 16px)`;
  const position = useRef<{ left: number; top: number } | undefined>(undefined);
  const drag = useRef<
    | {
        id: number;
        x: number;
        y: number;
        left: number;
        top: number;
        width: number;
        height: number;
      }
    | undefined
  >(undefined);
  useLayoutEffect(() => {
    if (visible && !full) {
      raiseTool(panel.current);
    }
  }, [visible, full]);
  useLayoutEffect(() => {
    const element = panel.current!;
    const fit = () => {
      if (full || !visible) {
        return;
      }
      const rect = element.getBoundingClientRect();
      const left = Math.max(
        8,
        Math.min(
          innerWidth - rect.width - 8,
          position.current?.left ?? (innerWidth - rect.width) / 2,
        ),
      );
      const top = Math.max(
        8,
        Math.min(
          innerHeight - rect.height - 8,
          position.current?.top ?? (innerHeight - rect.height) / 2,
        ),
      );
      element.style.left = `${left}px`;
      element.style.top = `${top}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [full, visible, width, height]);

  const begin = (event: PointerEvent) => {
    if (event.button !== 0) {
      return;
    }
    const rect = panel.current!.getBoundingClientRect();
    drag.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.preventDefault();
    event.stopPropagation();
  };
  const end = () => {
    drag.current = undefined;
  };
  const resize = (w: number, h: number, left: number, top: number) => {
    position.current = { left, top };
    setSize({
      width: Math.min(innerWidth - left - 8, Math.max(280, w)),
      height: Math.min(innerHeight - top - 8, Math.max(200, h)),
    });
  };
  const maximize = () => {
    if (!full) {
      const { left, top } = panel.current!.getBoundingClientRect();
      position.current = { left, top };
    }
    setFull(!full);
  };

  return (
    <MaterialPanel
      ref={panel}
      onPointerDownCapture={() => raiseTool(panel.current)}
      className={`fc-floating-tool ${className || ""}`}
      role="dialog"
      aria-label={title}
      data-fullscreen={full || undefined}
      style={{
        display: visible ? "flex" : "none",
        position: "fixed",
        ...(full && { inset: 0 }),
        width: full
          ? "100vw"
          : `min(${size?.width ?? width}px, calc(100vw - 16px))`,
        height: full
          ? viewportHeight
          : height && `min(${size?.height ?? height}px, ${availableHeight})`,
        maxHeight: full ? viewportHeight : availableHeight,
        flexDirection: "column",
        overflow: "hidden",
        background: "#fff",
        color: "#282828",
        borderRadius: full ? 0 : 20,
        zIndex: full ? 1390 : 45,
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation();
          if (full) {
            setFull(false);
          } else {
            onClose();
          }
        }
      }}
    >
      <header
        className="fc-floating-header"
        onPointerDown={(event) => {
          if (
            !full &&
            !(event.target as Element).closest(
              "button,input,select,[contenteditable]",
            )
          ) {
            begin(event);
          }
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          const element = panel.current;
          if (!element || start?.id !== event.pointerId) {
            return;
          }
          const left = Math.max(
            8,
            Math.min(
              innerWidth - start.width - 8,
              start.left + event.clientX - start.x,
            ),
          );
          const top = Math.max(
            8,
            Math.min(
              innerHeight - start.height - 8,
              start.top + event.clientY - start.y,
            ),
          );
          position.current = { left, top };
          element.style.left = `${left}px`;
          element.style.top = `${top}px`;
        }}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
      >
        {leadingActions}
        <strong className="fc-floating-title">{titleContent ?? title}</strong>
        <div className="fc-floating-actions">
          {headerActions}
          {!!height && (
            <button
              type="button"
              className="fc-floating-chrome"
              aria-label={t(
                full ? "fcboard.media_exit_fullscreen" : "fcboard.fullscreen",
              )}
              aria-pressed={full}
              onClick={maximize}
            >
              {fullscreenIcon}
            </button>
          )}
          <button
            type="button"
            className="fc-floating-chrome"
            aria-label={t("buttons.close")}
            onClick={onClose}
          >
            {CloseIcon}
          </button>
        </div>
      </header>
      {children}
      {!!height && !full && (
        <button
          type="button"
          className="fc-floating-resize"
          aria-label={t("fcboard.size")}
          onPointerDown={begin}
          onPointerMove={(event) => {
            const start = drag.current;
            if (start?.id === event.pointerId) {
              resize(
                start.width + event.clientX - start.x,
                start.height + event.clientY - start.y,
                start.left,
                start.top,
              );
            }
          }}
          onPointerUp={end}
          onPointerCancel={end}
          onLostPointerCapture={end}
          onKeyDown={(event) => {
            const x =
              event.key === "ArrowLeft"
                ? -24
                : event.key === "ArrowRight"
                ? 24
                : 0;
            const y =
              event.key === "ArrowUp"
                ? -24
                : event.key === "ArrowDown"
                ? 24
                : 0;
            if (x || y) {
              event.preventDefault();
              const rect = panel.current!.getBoundingClientRect();
              resize(rect.width + x, rect.height + y, rect.left, rect.top);
            }
          }}
        >
          <FactoryWebResizeIcon />
        </button>
      )}
    </MaterialPanel>
  );
};
