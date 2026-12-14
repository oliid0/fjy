import { Popper } from "@mui/material";

import { t, useI18n } from "@fcboard/fcboard/i18n";
import { useEffect, useId, useRef, useState } from "react";

import { exportToCanvas } from "@fcboard/fcboard";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { boardCanvasSize, boardPageExportOptions } from "./boardExport";
import { classroomCommands } from "./commands";
import {
  keepSpotlightVisible,
  spotlightMenu,
  spotlightStar,
} from "./spotlightGeometry";

import { FactoryColorWheel } from "./FactoryColorWheel";

import "./Spotlight.scss";

/** A board-local spotlight also works on devices without the OEM spotlight app. */
export const Spotlight = ({ api }: { api: FcboardImperativeAPI }) => {
  useI18n();
  const maskId = useId();
  const shapes = { circle: "○", rectangle: "□", triangle: "△", star: "☆" };
  const [shape, setShape] = useState<keyof typeof shapes>("circle");
  const [popup, setPopup] = useState<"shape" | "settings" | "zoom" | null>(
    null,
  );
  const [alpha, setAlpha] = useState(0);
  const [picker, setPicker] = useState(false);
  const [backdrop, setBackdrop] = useState("#000000");
  const pickerAnchor = useRef<HTMLSpanElement>(null);
  const popupState = useRef({ popup, picker });
  popupState.current = { popup, picker };
  const [state, setState] = useState({
    open: false,
    x: window.innerWidth / 2,
    y: window.innerHeight / 2,
    radius: Math.max(
      48,
      Math.min(
        600,
        window.innerHeight / (window.innerWidth >= window.innerHeight ? 4 : 5),
      ),
    ),
    halfHeight:
      window.innerHeight / 2 -
      window.innerHeight / (window.innerWidth >= window.innerHeight ? 4 : 5),
  });
  const [zoom, setZoom] = useState(1);
  const [zoomError, setZoomError] = useState("");
  const [captured, setCaptured] = useState(false);
  const lens = useRef<HTMLDivElement>(null);
  const magnifying = state.open && zoom > 1;
  useEffect(() => {
    const layer = lens.current;
    if (!magnifying || !layer) {
      return;
    }
    let current = true;
    let capturing = false;
    let dirty = false;
    const capture = async () => {
      if (capturing) {
        dirty = true;
        return;
      }
      capturing = true;
      const view = api.getAppState();
      const size = boardCanvasSize(view);
      try {
        const canvas = await exportToCanvas(
          boardPageExportOptions(
            {
              elements: api.getSceneElements(),
              files: api.getFiles(),
              view,
            },
            size,
          ),
        );
        if (!current) {
          return;
        }
        Object.assign(canvas.style, {
          width: `${size.width}px`,
          height: `${size.height}px`,
          position: "absolute",
          left: `${view.offsetLeft || 0}px`,
          top: `${view.offsetTop || 0}px`,
        });
        layer.replaceChildren(canvas);
        setCaptured(true);
      } catch (error) {
        if (!current) {
          return;
        }
        setZoomError(String(error));
        dirty = false;
        setZoom(1);
      } finally {
        capturing = false;
        if (current && dirty) {
          dirty = false;
          void capture();
        }
      }
    };
    let subscribed = false;
    const stop = api.onSceneMutation?.(() => {
      if (subscribed) {
        void capture();
      }
    });
    subscribed = true;
    void capture();
    window.addEventListener("resize", capture);
    return () => {
      current = false;
      stop?.();
      window.removeEventListener("resize", capture);
      layer.replaceChildren();
      setCaptured(false);
    };
  }, [api, magnifying]);
  const [maskColor, setMaskColor] = useState("#000000");
  const dragging = useRef<
    | {
        id: number;
        resize: boolean;
        x: number;
        y: number;
        state: typeof state;
      }
    | undefined
  >(undefined);
  const frame = useRef(0);
  const pending = useRef<typeof state | undefined>(undefined);
  const flush = () => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (pending.current) {
      setState(pending.current);
      pending.current = undefined;
    }
    dragging.current = undefined;
  };
  useEffect(() => {
    const release = classroomCommands.register(
      "tools.spotlight",
      "Spotlight: args.open=true|false, x/y in screen coordinates, radius=48..600, shape=circle|rectangle|triangle|star, color=#RRGGBB, alpha=0..255 for the inner white overlay. Drag from inside the aperture.",
      (args) => {
        if (
          (args.shape !== undefined &&
            !["circle", "rectangle", "triangle", "star"].includes(
              String(args.shape),
            )) ||
          (args.open !== undefined && typeof args.open !== "boolean") ||
          (args.color !== undefined &&
            (typeof args.color !== "string" ||
              !/^#[0-9a-f]{6}$/i.test(args.color))) ||
          (args.alpha !== undefined &&
            (typeof args.alpha !== "number" ||
              !Number.isInteger(args.alpha) ||
              args.alpha < 0 ||
              args.alpha > 255)) ||
          ["x", "y", "radius"].some(
            (key) =>
              args[key] !== undefined &&
              (typeof args[key] !== "number" || !Number.isFinite(args[key])),
          ) ||
          (typeof args.radius === "number" &&
            (args.radius < 48 || args.radius > 600))
        ) {
          throw new Error(t("fcboard.invalid_spotlight_parameters"));
        }
        if (args.open !== false) {
          setZoom(1);
          setZoomError("");
        }
        if (typeof args.shape === "string") {
          setShape(args.shape as keyof typeof shapes);
        }
        cancelAnimationFrame(frame.current);
        frame.current = 0;
        pending.current = undefined;
        dragging.current = undefined;
        setPopup(null);
        setPicker(false);
        if (typeof args.color === "string") {
          const color = args.color.toLowerCase();
          setMaskColor(color);
          setBackdrop(
            ["#000000", "#ff0000", "#00a1ea"].includes(color)
              ? color
              : "custom",
          );
        }
        if (typeof args.alpha === "number") {
          setAlpha(args.alpha);
        }
        setState((previous) => ({
          open: args.open !== false,
          x: Math.max(
            0,
            Math.min(window.innerWidth, Number(args.x ?? previous.x)),
          ),
          y: Math.max(
            0,
            Math.min(window.innerHeight, Number(args.y ?? previous.y)),
          ),
          radius: Number(args.radius ?? previous.radius),
          halfHeight: Number(args.radius ?? previous.halfHeight),
        }));
      },
    );
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (popupState.current.picker) {
          setPicker(false);
        } else if (popupState.current.popup) {
          setPopup(null);
        } else {
          cancel();
          setState((previous) => ({ ...previous, open: false }));
        }
      }
    };
    const cancel = () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      pending.current = undefined;
      dragging.current = undefined;
    };
    const resize = () => {
      cancel();
      setState((previous) => ({
        ...previous,
        x: Math.min(window.innerWidth, previous.x),
        y: Math.min(window.innerHeight, previous.y),
      }));
    };
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", cancel);
    window.addEventListener("resize", resize);
    return () => {
      release();
      cancel();
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("resize", resize);
    };
  }, []);
  if (!state.open) {
    return null;
  }
  const visible = keepSpotlightVisible(
    state,
    window.innerWidth,
    window.innerHeight,
  );
  const maxRadius = Math.min(600, Math.max(48, (window.innerWidth - 120) / 2));
  const halfHeight = shape === "circle" ? visible.radius : visible.halfHeight;
  const menu = spotlightMenu(
    visible.x,
    visible.y,
    visible.radius,
    window.innerWidth,
    window.innerHeight,
  );
  const popupWidth = Math.min(
    popup === "shape" ? 208 : 218,
    window.innerWidth - 24,
  );
  const aperture = (outer = false) => {
    const border = outer ? 10 / 3 : 0;
    if (shape === "circle") {
      return <circle r={visible.radius + border} />;
    }
    if (shape === "rectangle") {
      return (
        <rect
          x={-visible.radius - border}
          y={-halfHeight - border}
          width={(visible.radius + border) * 2}
          height={(halfHeight + border) * 2}
        />
      );
    }
    return (
      <polygon
        points={
          shape === "star"
            ? spotlightStar(visible.radius, halfHeight, outer)
            : `0,${-halfHeight - (outer ? 20 / 3 : 0)} ${
                visible.radius + (outer ? 20 / 3 : 0)
              },${halfHeight + (outer ? 14 / 3 : 0)} ${
                -visible.radius - (outer ? 20 / 3 : 0)
              },${halfHeight + (outer ? 14 / 3 : 0)}`
        }
      />
    );
  };
  return (
    <div
      className="fc-spotlight"
      role="region"
      aria-label={t("fcboard.spotlight")}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 90,
        pointerEvents: "auto",
        touchAction: "none",
      }}
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) {
          return;
        }
        event.stopPropagation();
        setPopup(null);
        setPicker(false);
        // MarkSizeView only moves an existing mark when the press starts inside it.
        if (
          dragging.current ||
          Math.abs(event.clientX - visible.x) > visible.radius + 8 ||
          Math.abs(event.clientY - visible.y) > halfHeight + 8
        ) {
          return;
        }
        dragging.current = {
          id: event.pointerId,
          resize: false,
          x: event.clientX,
          y: event.clientY,
          state: { ...visible, halfHeight },
        };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={(event) => {
        const start = dragging.current;
        if (start?.id !== event.pointerId) {
          return;
        }
        event.stopPropagation();
        const change = Math.max(
          Math.max(48 - start.state.radius, 48 - start.state.halfHeight),
          Math.min(
            Math.min(
              maxRadius - start.state.radius,
              600 - start.state.halfHeight,
            ),
            event.clientY - start.y,
          ),
        );
        pending.current = keepSpotlightVisible(
          start.resize
            ? {
                ...start.state,
                radius: start.state.radius + change,
                halfHeight: start.state.halfHeight + change,
              }
            : {
                ...start.state,
                x: Math.max(
                  0,
                  Math.min(
                    window.innerWidth,
                    start.state.x + event.clientX - start.x,
                  ),
                ),
                y: Math.max(
                  0,
                  Math.min(
                    window.innerHeight,
                    start.state.y + event.clientY - start.y,
                  ),
                ),
              },
          window.innerWidth,
          window.innerHeight,
        );
        if (!frame.current) {
          frame.current = requestAnimationFrame(() => {
            frame.current = 0;
            if (pending.current) {
              setState(pending.current);
              pending.current = undefined;
            }
          });
        }
      }}
      onPointerUp={(event) => {
        if (dragging.current?.id === event.pointerId) {
          flush();
        }
      }}
      onPointerCancel={(event) => {
        if (dragging.current?.id === event.pointerId) {
          flush();
        }
      }}
      onLostPointerCapture={(event) => {
        if (dragging.current?.id === event.pointerId) {
          flush();
        }
      }}
    >
      <div
        className="fc-spotlight-ring"
        style={{
          left: visible.x - visible.radius,
          top: visible.y - halfHeight,
          width: visible.radius * 2,
          height: halfHeight * 2,
          boxShadow: `0 0 0 200vmax ${maskColor}`,
        }}
      >
        {magnifying && (
          <div className="fc-spotlight-lens">
            <div
              ref={lens}
              style={{
                transformOrigin: "0 0",
                transform: `translate3d(${
                  visible.radius - visible.x * zoom
                }px,${halfHeight - visible.y * zoom}px,0) scale(${zoom})`,
              }}
            />
          </div>
        )}
        <svg
          aria-hidden="true"
          width={visible.radius * 2 + 16}
          height={halfHeight * 2 + 16}
          style={{ position: "absolute", inset: -8, pointerEvents: "none" }}
        >
          <defs>
            <mask
              id={maskId}
              maskUnits="userSpaceOnUse"
              x="0"
              y="0"
              width="100%"
              height="100%"
            >
              <rect width="100%" height="100%" fill="white" />
              <g
                transform={`translate(${visible.radius + 8} ${halfHeight + 8})`}
                fill="black"
              >
                {aperture()}
              </g>
            </mask>
          </defs>
          <rect
            width="100%"
            height="100%"
            fill={maskColor}
            mask={`url(#${maskId})`}
          />
          <g
            transform={`translate(${visible.radius + 8} ${halfHeight + 8})`}
            fill="white"
            fillOpacity={alpha / 255}
          >
            {aperture()}
          </g>
          <g mask={`url(#${maskId})`}>
            <g
              transform={`translate(${visible.radius + 8} ${halfHeight + 8})`}
              fill="#9f9f9f"
            >
              {aperture(true)}
            </g>
          </g>
        </svg>
      </div>
      {(zoomError || (magnifying && !captured)) && (
        <div className="fc-notice" role={zoomError ? "alert" : "status"}>
          {zoomError || t("labels.loadingScene")}
        </div>
      )}
      <div
        className="fc-spotlight-controls"
        style={{
          left: menu.x,
          top: menu.y,
        }}
      >
        <button
          type="button"
          className="fc-spotlight-shape-button"
          aria-label={t("fcboard.spotlight_shape")}
          aria-expanded={popup === "shape"}
          onClick={() => {
            setPicker(false);
            setPopup(popup === "shape" ? null : "shape");
          }}
        />
        <button
          type="button"
          className="fc-spotlight-settings-button"
          aria-label={t("fcboard.settings")}
          aria-expanded={popup === "settings"}
          onClick={() => {
            setPicker(false);
            setPopup(popup === "settings" ? null : "settings");
          }}
        />
        <button
          type="button"
          className="fc-spotlight-zoom-button"
          aria-label={t("fcboard.zoom_level")}
          aria-expanded={popup === "zoom"}
          onClick={() => {
            setPicker(false);
            setPopup(popup === "zoom" ? null : "zoom");
          }}
        >
          <svg
            width="30"
            height="30"
            viewBox="0 0 32 32"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.3"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="13" cy="13" r="9" />
            <path d="M20 20l8 8M9 13h8M13 9v8" />
          </svg>
        </button>
        {popup && (
          <div
            className="fc-spotlight-popup"
            data-shapes={popup === "shape"}
            data-left={menu.popupLeft}
            style={{
              width: popupWidth,
              left: Math.max(
                12,
                Math.min(
                  window.innerWidth - popupWidth - 12,
                  menu.popupLeft ? menu.x - popupWidth - 12 : menu.x + 62,
                ),
              ),
              top: Math.max(
                12,
                Math.min(
                  window.innerHeight - 110,
                  menu.y +
                    (popup === "shape" ? -11 : popup === "zoom" ? 86 : 37),
                ),
              ),
            }}
            role="group"
            aria-label={t(
              popup === "shape"
                ? "fcboard.spotlight_shape"
                : popup === "zoom"
                ? "fcboard.zoom_level"
                : "fcboard.settings",
            )}
          >
            {popup === "zoom" ? (
              <label className="fc-spotlight-alpha fc-spotlight-zoom">
                <input
                  type="range"
                  min={1}
                  max={5}
                  step={0.05}
                  value={zoom}
                  aria-label={t("fcboard.zoom_level")}
                  aria-valuetext={`${zoom.toFixed(2)}×`}
                  style={{
                    background: `linear-gradient(to right, #36bfff ${
                      (zoom - 1) * 25
                    }%, #ffffff80 ${(zoom - 1) * 25}%)`,
                  }}
                  onChange={(event) => {
                    setZoomError("");
                    setZoom(Number(event.currentTarget.value));
                  }}
                />
                <output>{Number(zoom.toFixed(2))}×</output>
              </label>
            ) : popup === "shape" ? (
              (Object.keys(shapes) as (keyof typeof shapes)[]).map((value) => (
                <button
                  key={value}
                  type="button"
                  data-shape={value}
                  aria-label={shapes[value]}
                  aria-pressed={shape === value}
                  onClick={() => {
                    setShape(value);
                    setPopup(null);
                  }}
                />
              ))
            ) : (
              <>
                <div className="fc-spotlight-swatches">
                  {["#000000", "#ff0000", "#00a1ea"].map((color) => (
                    <button
                      key={color}
                      type="button"
                      aria-label={color}
                      aria-pressed={backdrop === color}
                      data-color={color}
                      onClick={() => {
                        setPicker(false);
                        setBackdrop(color);
                        setMaskColor(color);
                      }}
                    />
                  ))}
                  <button
                    type="button"
                    className="fc-spotlight-color"
                    aria-label={t("fcboard.colour")}
                    aria-expanded={picker}
                    aria-pressed={backdrop === "custom"}
                    onClick={() => {
                      setBackdrop("custom");
                      setPicker(!picker);
                    }}
                  >
                    <span
                      ref={pickerAnchor}
                      className="fc-spotlight-custom-chip"
                      style={{
                        backgroundColor:
                          backdrop === "custom" ? maskColor : undefined,
                      }}
                    />
                  </button>
                </div>
                <label className="fc-spotlight-alpha">
                  {t("labels.opacity")}
                  <input
                    type="range"
                    min={0}
                    max={255}
                    value={alpha}
                    aria-label={t("labels.opacity")}
                    style={{
                      background: `linear-gradient(to right, #e6e6e6 ${
                        (alpha / 255) * 100
                      }%, #8a8a8a ${(alpha / 255) * 100}%)`,
                    }}
                    onInput={(event) =>
                      setAlpha(Number(event.currentTarget.value))
                    }
                    onChange={(event) => setAlpha(Number(event.target.value))}
                  />
                </label>
              </>
            )}
          </div>
        )}
        {picker && popup === "settings" && (
          <Popper
            open
            anchorEl={pickerAnchor.current}
            placement="left-start"
            modifiers={[
              {
                name: "flip",
                options: { fallbackPlacements: ["top-end", "right-start"] },
              },
              { name: "preventOverflow", options: { padding: 12 } },
            ]}
            className="fc-spotlight-picker"
            role="dialog"
            aria-label={t("fcboard.colour")}
          >
            <FactoryColorWheel value={maskColor} onChange={setMaskColor} />
          </Popper>
        )}
        <button
          className="fc-spotlight-close-button"
          aria-label={t("fcboard.close_spotlight")}
          onClick={() => {
            flush();
            setState((previous) => ({ ...previous, open: false }));
          }}
        />
      </div>
      <button
        className="fc-spotlight-resize"
        role="slider"
        aria-label={t("fcboard.spotlight_size")}
        aria-valuemin={48}
        aria-valuemax={maxRadius}
        aria-valuenow={Math.round(visible.radius)}
        style={{
          left: menu.resizeX,
          top: menu.resizeY,
        }}
        onPointerDown={(event) => {
          event.stopPropagation();
          if (dragging.current) {
            return;
          }
          setPopup(null);
          dragging.current = {
            id: event.pointerId,
            resize: true,
            x: event.clientX,
            y: event.clientY,
            state: { ...visible, halfHeight },
          };
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }}
        onKeyDown={(event) => {
          if (
            [
              "ArrowUp",
              "ArrowRight",
              "ArrowDown",
              "ArrowLeft",
              "Home",
              "End",
            ].includes(event.key)
          ) {
            event.preventDefault();
            const delta = ["ArrowUp", "ArrowRight"].includes(event.key)
              ? 12
              : -12;
            const resize = (size: number, max: number) =>
              event.key === "Home"
                ? 48
                : event.key === "End"
                ? max
                : Math.max(48, Math.min(max, size + delta));
            const radius = resize(visible.radius, maxRadius);
            setState({
              ...visible,
              radius,
              halfHeight: shape === "circle" ? radius : resize(halfHeight, 600),
            });
          }
        }}
      />
    </div>
  );
};
