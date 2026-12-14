import { FactoryColorPicker } from "@fcboard/fcboard/components/FactoryPenSettings";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getCommonBounds } from "@fcboard/element";
import { ToolbarExtras, convertToFcboardElements } from "@fcboard/fcboard";
import { viewportCoordsToSceneCoords } from "@fcboard/common";
import { t, useI18n } from "@fcboard/fcboard/i18n";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { classroomCommands } from "./commands";
import { contentViewport } from "./board";
import { findVisibleContentPosition } from "./placement";
import { factoryShapeCatalog } from "./factoryShapeGeometry";
import { FactoryShapeIcon } from "./factoryShapeIcons";
import { renderWidget, widgetDefaults, widgetShapes } from "./widgets";
import { TransientMessage } from "./TransientMessage";
import { forwardEraseContact } from "./canvasContact";

import "./FactoryShapes.scss";

import type { PointerEvent as ReactPointerEvent } from "react";

import type { FactoryShapeStyle, ShapePoint } from "./factoryShapeGeometry";
import type { Widget, WidgetKind } from "./widgets";
import type { InkStroke } from "./documents";

const prefix = "factory-shape:";
const colors = [
  "#ffffff",
  "#1525d9",
  "#000000",
  "#ffc000",
  "#f90000",
  "#00a737",
  "#510d82",
];

const shapeTarget = (api: FcboardImperativeAPI) => {
  const document = classroomCommands.read("document") as
    | { id?: string; page?: number }
    | undefined;
  const board = classroomCommands.read("boards") as
    | { active?: string }
    | undefined;
  return document
    ? `doc:${document.id}:${document.page}`
    : `board:${board?.active || api.id}`;
};

export const draggedFactoryShape = (
  index: number,
  start: ShapePoint,
  end: ShapePoint,
  style: FactoryShapeStyle,
  id: string = crypto.randomUUID(),
): Widget => {
  const kind = factoryShapeCatalog[index][0];
  const params = widgetDefaults();
  params.factory = true;
  params.solid.stroke = style.color;
  params.strokeWidth = style.width;
  params.opacity = style.opacity;
  const widget: Widget = {
    id,
    kind: index < 12 ? "shape" : (kind as WidgetKind),
    params,
    position: { x: start[0], y: start[1] },
  };
  if (index < 12) {
    params.shape = {
      kind,
      start: [0, 0],
      end: [end[0] - start[0], end[1] - start[1]],
      fill: style.fill,
      width: style.width,
      opacity: style.opacity,
    };
    return widget;
  }
  const width = Math.max(1, Math.abs(end[0] - start[0]));
  const height = Math.max(1, Math.abs(end[1] - start[1]));
  const side = Math.max(width, height);
  // HShapeObject 11/12/13/14/15 use the larger drag side. Cylinder,
  // frustum and prism keep the independent drag extents (cases 16/17/18).
  const uniform = ["cube", "sphere", "pyramid", "cone", "hemisphere"].includes(
    kind,
  );
  const scale = side / (kind === "cube" ? 120 : 180);
  params.stretchX = uniform ? scale : width / 180;
  params.stretchY = uniform
    ? scale
    : height / (kind === "cylinder" ? 180 : 200);
  widget.position = {
    x: Math.min(start[0], end[0]),
    y: Math.min(start[1], end[1]) - (kind === "cube" ? side / 2 : 0),
  };
  return widget;
};

/** HAutoShapeWindow chooses a tool. Pointer-up commits the drag to one typed widget. */
export const FactoryShapes = ({ api }: { api: FcboardImperativeAPI }) => {
  useI18n();
  const [state, setState] = useState(() => api.getAppState());
  const [documentStage, setDocumentStage] = useState<HTMLElement | null>(null);
  const [preview, setPreview] = useState<Widget | null>(null);
  const [error, setError] = useState("");
  const gesture = useRef<
    | {
        id: string;
        pointer: number;
        index: number;
        start: ShapePoint;
        end: ShapePoint;
        style: FactoryShapeStyle;
        target: string;
        revision: number;
      }
    | undefined
  >(undefined);
  const layer = useRef<SVGSVGElement>(null);
  const lastSizes = useRef(new Map<number, ShapePoint>());
  const handlers = useRef<
    | {
        move: (event: ReactPointerEvent) => void;
        finish: (event: ReactPointerEvent) => void;
      }
    | undefined
  >(undefined);
  const previewFrame = useRef<number | undefined>(undefined);
  const identity = () => shapeTarget(api);
  const liveTarget = useRef("");
  const cancel = () => {
    if (previewFrame.current !== undefined) {
      cancelAnimationFrame(previewFrame.current);
      previewFrame.current = undefined;
    }
    gesture.current = undefined;
    setPreview(null);
  };
  useEffect(() => {
    let active = true;
    const stop = classroomCommands.register(
      "shapes.insert",
      `Insert one original factory shape: args.kind=${factoryShapeCatalog
        .map(([kind]) => kind)
        .join(
          "|",
        )}; Optional args.start=[x,y] and args.end=[x,y] specify exact scene/document extents; omit both for an automatically placed shape bounded to about 160 screen pixels. If args.revision is supplied it must match canvas.inspect. Uses the independent shape color/fill settings and current width/opacity; returns the actual widget id and committed object ids. All parts remain one editable/erasable object. Inspect again after opening or changing the visible page.`,
      async (args) => {
        const index = factoryShapeCatalog.findIndex(
          ([kind]) => kind === args.kind,
        );
        const validPoint = (value: unknown): value is ShapePoint =>
          Array.isArray(value) &&
          value.length === 2 &&
          value.every(
            (coordinate) =>
              typeof coordinate === "number" &&
              Number.isFinite(coordinate) &&
              Math.abs(coordinate) <= 1e6,
          );
        if (
          Object.keys(args).some(
            (key) =>
              !["kind", "start", "end", "revision", "signal"].includes(key),
          ) ||
          index < 0 ||
          ((args.start !== undefined || args.end !== undefined) &&
            (!validPoint(args.start) || !validPoint(args.end))) ||
          (args.revision !== undefined && !Number.isInteger(args.revision)) ||
          (args.signal !== undefined && !(args.signal instanceof AbortSignal))
        ) {
          throw new Error(t("fcboard.invalid_ai_command_please_try_again"));
        }
        const signal = args.signal as AbortSignal | undefined;
        signal?.throwIfAborted();
        const target = shapeTarget(api);
        const revision = args.revision ?? classroomCommands.revision;
        const automatic = args.start === undefined;
        const start = (args.start || [0, 0]) as ShapePoint;
        const end = (args.end || [120, 120]) as ShapePoint;
        const assertCurrent = () => {
          signal?.throwIfAborted();
          if (
            !active ||
            revision !== classroomCommands.revision ||
            target !== shapeTarget(api)
          ) {
            throw new DOMException(
              "Shape target changed; inspect the visible canvas again",
              "AbortError",
            );
          }
        };
        assertCurrent();
        if (
          Math.hypot(end[0] - start[0], end[1] - start[1]) < 3 ||
          end.some(
            (coordinate, axis) => Math.abs(coordinate - start[axis]) > 1e6,
          )
        ) {
          throw new Error(t("fcboard.invalid_ai_command_please_try_again"));
        }
        const document = classroomCommands.read("document") as
          | {
              ink: InkStroke[];
              pen?: { color: string; penWidth: number; opacity: number };
            }
          | undefined;
        if (document && !classroomCommands.has("document.widget")) {
          throw new Error(
            t("fcboard.command_unavailable_command", {
              command: "document.widget",
            }),
          );
        }
        const state = api.getAppState();
        let widget = draggedFactoryShape(index, start, end, {
          color: state.whiteboardShapeStyle?.color || "#000000",
          width:
            document?.pen?.penWidth ||
            state.currentItemStrokeWidth /
              (state.currentItemPenMode === "brush" ? 2 : 1),
          opacity: document?.pen?.opacity ?? state.currentItemOpacity,
          fill: state.whiteboardShapeStyle?.fill ?? false,
        });
        if (automatic) {
          const layout = classroomCommands.read("document.layout") as
            | { viewport: ReturnType<typeof contentViewport>; scale: number }
            | undefined;
          const viewport = layout?.viewport || contentViewport(api);
          const scale = layout?.scale || state.zoom.value;
          const dimensions = () =>
            getCommonBounds(convertToFcboardElements(widgetShapes(widget)));
          const [left, top, right, bottom] = dimensions();
          const ratio = Math.min(
            160 / scale / (right - left),
            160 / scale / (bottom - top),
            ((viewport.right - viewport.left) * 0.35) / (right - left),
            ((viewport.bottom - viewport.top) * 0.35) / (bottom - top),
          );
          widget = draggedFactoryShape(
            index,
            [0, 0],
            [120 * ratio, 120 * ratio],
            {
              color: state.whiteboardShapeStyle?.color || "#000000",
              width: document?.pen?.penWidth || state.currentItemStrokeWidth,
              opacity: document?.pen?.opacity ?? state.currentItemOpacity,
              fill: state.whiteboardShapeStyle?.fill ?? false,
            },
          );
          const bounds = dimensions();
          const canvas = classroomCommands.read("canvas") as
            | { elements?: { bounds: number[] }[] }
            | undefined;
          const origin = findVisibleContentPosition(
            {
              x: (viewport.left + viewport.right - (bounds[2] - bounds[0])) / 2,
              y: (viewport.top + viewport.bottom - (bounds[3] - bounds[1])) / 2,
            },
            { width: bounds[2] - bounds[0], height: bounds[3] - bounds[1] },
            viewport,
            (canvas?.elements || []).map(({ bounds }) => ({
              left: bounds[0],
              top: bounds[1],
              right: bounds[2],
              bottom: bounds[3],
            })),
            8 / scale,
          );
          if (!origin) {
            throw new Error(
              t(
                "fcboard.there_is_not_enough_visible_space_leave_some_room_for_writing",
              ),
            );
          }
          widget.position = {
            x: origin.x - bounds[0],
            y: origin.y - bounds[1],
          };
        }
        assertCurrent();
        let commit: Promise<unknown> | undefined;
        const elements = renderWidget(api, widget, true, {
          exact: true,
          onDocumentCommit: (pending) => {
            commit = pending;
          },
        });
        await commit;
        assertCurrent();
        const visible = document
          ? (classroomCommands.read("document") as { ink: InkStroke[] }).ink
          : api.getSceneElements();
        const committed = new Set(visible.map((item) => item.id));
        if (
          !elements.length ||
          elements.some((element) => !committed.has(element.id))
        ) {
          throw new Error(
            "Shape insertion did not commit to the visible canvas",
          );
        }
        return {
          id: widget.id,
          kind: args.kind,
          ids: elements.map((element) => element.id),
          coordinates: document ? "document" : "scene",
          bounds: getCommonBounds(elements),
        };
      },
    );
    return () => {
      active = false;
      stop();
    };
  }, [api]);
  useEffect(() => {
    const refresh = () => {
      const next = api.getAppState();
      setState((previous) =>
        previous.activeTool.type === next.activeTool.type &&
        previous.activeTool.customType === next.activeTool.customType &&
        previous.scrollX === next.scrollX &&
        previous.scrollY === next.scrollY &&
        previous.zoom.value === next.zoom.value &&
        previous.toolbarHidden === next.toolbarHidden &&
        (
          [
            "whiteboardShapeStyle",
            "currentItemStrokeWidth",
            "currentItemPenMode",
            "currentItemOpacity",
          ] as const
        ).every((key) => previous[key] === next[key])
          ? previous
          : next,
      );
      setDocumentStage(
        classroomCommands.read("document")
          ? document.querySelector<HTMLElement>(".fc-document-stage")
          : null,
      );
      if (
        gesture.current &&
        (gesture.current.target !== identity() ||
          gesture.current.revision !== classroomCommands.revision ||
          api.getAppState().activeTool.customType !==
            `${prefix}${gesture.current.index}`)
      ) {
        cancel();
      }
    };
    const refreshTarget = () => {
      liveTarget.current = identity();
      refresh();
    };
    const stop = api.onChange(refresh);
    const stopDocument = classroomCommands.watch("document", refreshTarget);
    const stopBoards = classroomCommands.watch("boards", refreshTarget);
    const stopInvalidate = classroomCommands.onInvalidate(cancel);
    const outsideMove = (event: PointerEvent) => {
      if (
        !(event.target instanceof Node) ||
        !layer.current?.contains(event.target)
      ) {
        handlers.current?.move(event as unknown as ReactPointerEvent);
      }
    };
    const outsideUp = (event: PointerEvent) => {
      if (
        !(event.target instanceof Node) ||
        !layer.current?.contains(event.target)
      ) {
        handlers.current?.finish(event as unknown as ReactPointerEvent);
      }
    };
    window.addEventListener("pointermove", outsideMove);
    window.addEventListener("pointerup", outsideUp);
    window.addEventListener("blur", cancel);
    window.addEventListener("resize", cancel);
    refresh();
    return () => {
      cancel();
      stop();
      stopDocument();
      stopBoards();
      stopInvalidate();
      window.removeEventListener("pointermove", outsideMove);
      window.removeEventListener("pointerup", outsideUp);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("resize", cancel);
    };
    // Targets are read live when a document or board changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);
  const active =
    state.activeTool?.type === "custom" &&
    state.activeTool.customType?.startsWith(prefix)
      ? Number(state.activeTool.customType.slice(prefix.length))
      : -1;
  const color = state.whiteboardShapeStyle?.color || "#000000";
  const filled = state.whiteboardShapeStyle?.fill ?? false;
  const point = (event: ReactPointerEvent): ShapePoint => {
    if (documentStage) {
      const bounds = documentStage.getBoundingClientRect();
      const scale = bounds.width / 1000;
      return [
        (event.clientX - bounds.left) / scale,
        (event.clientY - bounds.top) / scale,
      ];
    }
    const value = viewportCoordsToSceneCoords(event, api.getAppState());
    return [value.x, value.y];
  };
  const move = (event: ReactPointerEvent) => {
    const current = gesture.current;
    if (!current || current.pointer !== event.pointerId) {
      return;
    }
    if (
      current.target !== liveTarget.current ||
      current.revision !== classroomCommands.revision
    ) {
      cancel();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    current.end = point(event);
    if (previewFrame.current === undefined) {
      previewFrame.current = requestAnimationFrame(() => {
        previewFrame.current = undefined;
        if (gesture.current === current) {
          setPreview(
            draggedFactoryShape(
              current.index,
              current.start,
              current.end,
              current.style,
              current.id,
            ),
          );
        }
      });
    }
  };
  const finish = (event: ReactPointerEvent) => {
    const current = gesture.current;
    if (!current || current.pointer !== event.pointerId) {
      return;
    }
    move(event);
    if (gesture.current !== current) {
      return;
    }
    if (current.target !== identity()) {
      cancel();
      return;
    }
    gesture.current = undefined;
    if (previewFrame.current !== undefined) {
      cancelAnimationFrame(previewFrame.current);
      previewFrame.current = undefined;
    }
    if (
      Math.hypot(
        current.end[0] - current.start[0],
        current.end[1] - current.start[1],
      ) < 3
    ) {
      const scale = documentStage
        ? documentStage.getBoundingClientRect().width / 1000
        : api.getAppState().zoom.value;
      const size = lastSizes.current.get(current.index) || [
        160 / scale,
        120 / scale,
      ];
      current.end = [current.start[0] + size[0], current.start[1] + size[1]];
    }
    try {
      lastSizes.current.set(current.index, [
        current.end[0] - current.start[0],
        current.end[1] - current.start[1],
      ]);
      const widget = draggedFactoryShape(
        current.index,
        current.start,
        current.end,
        current.style,
        current.id,
      );
      setPreview(widget);
      const clear = () =>
        setPreview((visible) => (visible?.id === widget.id ? null : visible));
      renderWidget(api, widget, true, {
        exact: true,
        onDocumentCommit: (commit) => {
          void commit
            .catch((failure) => setError(String(failure)))
            .finally(clear);
        },
      });
      if (!documentStage) {
        if (api.setGizmoPreview) {
          api.setGizmoPreview(undefined, clear);
        } else {
          requestAnimationFrame(clear);
        }
      }
    } catch (failure) {
      setPreview(null);
      setError(String(failure));
    }
  };
  handlers.current = { move, finish };
  const surface =
    active >= 0 && active < factoryShapeCatalog.length ? (
      <svg
        ref={layer}
        className="fc-factory-shape-drawing"
        data-factory-shape={factoryShapeCatalog[active][0]}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          zIndex: "var(--zIndex-svgLayer)",
          touchAction: "none",
          pointerEvents: "auto",
          cursor: "crosshair",
        }}
        onPointerDown={(event) => {
          if (forwardEraseContact(api, event)) {
            return;
          }
          if (event.button > 0) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          if (gesture.current) {
            cancel();
            return;
          }
          setError("");
          const document = classroomCommands.read("document") as
            | { pen?: { color: string; penWidth: number; opacity: number } }
            | undefined;
          const start = point(event);
          liveTarget.current = identity();
          gesture.current = {
            id: crypto.randomUUID(),
            pointer: event.pointerId,
            index: active,
            start,
            end: start,
            style: {
              color,
              width:
                document?.pen?.penWidth ||
                state.currentItemStrokeWidth /
                  (state.currentItemPenMode === "brush" ? 2 : 1),
              opacity: document?.pen?.opacity ?? state.currentItemOpacity,
              fill: filled,
            },
            target: liveTarget.current,
            revision: classroomCommands.revision,
          };
          window.dispatchEvent(new Event("fcboard:shape-draw"));
          try {
            event.currentTarget.setPointerCapture?.(event.pointerId);
          } catch (failure) {
            if (
              !(failure instanceof Error) ||
              failure.name !== "NotFoundError"
            ) {
              cancel();
              setError(String(failure));
            }
          }
        }}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={(event) => {
          if (gesture.current?.pointer === event.pointerId) {
            cancel();
          }
        }}
        onLostPointerCapture={(event) => {
          if (gesture.current?.pointer === event.pointerId) {
            cancel();
          }
        }}
      >
        <g
          transform={
            documentStage
              ? `scale(${documentStage.getBoundingClientRect().width / 1000})`
              : `scale(${state.zoom.value}) translate(${state.scrollX} ${state.scrollY})`
          }
        >
          {preview &&
            widgetShapes(preview).map((shape, index) => {
              const x = preview.position.x + (shape.x || 0);
              const y = preview.position.y + (shape.y || 0);
              const props = {
                stroke: shape.strokeColor,
                strokeWidth: shape.strokeWidth,
                opacity: (shape.opacity ?? 100) / 100,
                fill: shape.backgroundColor || "none",
                strokeDasharray:
                  shape.strokeStyle === "dashed" ? "10 10" : undefined,
              };
              return shape.type === "line" || shape.type === "arrow" ? (
                <polyline
                  key={index}
                  points={shape.points
                    ?.map(([px, py]) => `${x + px},${y + py}`)
                    .join(" ")}
                  {...props}
                />
              ) : shape.type === "ellipse" ? (
                <ellipse
                  key={index}
                  cx={x + (shape.width || 0) / 2}
                  cy={y + (shape.height || 0) / 2}
                  rx={(shape.width || 0) / 2}
                  ry={(shape.height || 0) / 2}
                  {...props}
                />
              ) : shape.type === "rectangle" ? (
                <rect
                  key={index}
                  x={x}
                  y={y}
                  width={shape.width}
                  height={shape.height}
                  {...props}
                />
              ) : shape.type === "diamond" ? (
                <polygon
                  key={index}
                  points={`${x + (shape.width || 0) / 2},${y} ${
                    x + (shape.width || 0)
                  },${y + (shape.height || 0) / 2} ${
                    x + (shape.width || 0) / 2
                  },${y + (shape.height || 0)} ${x},${
                    y + (shape.height || 0) / 2
                  }`}
                  {...props}
                />
              ) : null;
            })}
        </g>
      </svg>
    ) : null;
  return (
    <>
      <ToolbarExtras placement="shapes">
        <div className="fc-factory-shape-menu">
          <div className="fc-shape-heading">{t("fcboard.shape")}</div>
          <div
            className="fc-factory-shape-grid"
            role="group"
            aria-label={t("fcboard.shape")}
          >
            {factoryShapeCatalog.map(([kind, label], index) => (
              <button
                key={kind}
                type="button"
                aria-label={t(label)}
                title={t(label)}
                aria-pressed={active === index}
                data-testid={`factory-shape-${kind}`}
                onClick={() =>
                  api.setActiveTool({
                    type: "custom",
                    customType: `${prefix}${index}`,
                  })
                }
              >
                <FactoryShapeIcon index={index} />
              </button>
            ))}
          </div>
          <div className="fc-shape-heading">{t("fcboard.colour")}</div>
          <div
            className="fc-factory-shape-colors"
            role="group"
            aria-label={t("fcboard.colour")}
          >
            {colors.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={t("fcboard.pen_colour_color", { color })}
                aria-pressed={
                  (
                    state.whiteboardShapeStyle?.color || "#000000"
                  ).toLowerCase() === color
                }
                onClick={() =>
                  api.updateScene({
                    appState: {
                      whiteboardShapeStyle: { color, fill: filled },
                    },
                  })
                }
              >
                <span style={{ background: color }} />
              </button>
            ))}
            <FactoryColorPicker
              value={color}
              onChange={(value) =>
                api.updateScene({
                  appState: {
                    whiteboardShapeStyle: { color: value, fill: filled },
                  },
                })
              }
            />
          </div>
        </div>
      </ToolbarExtras>
      {documentStage && surface
        ? createPortal(surface, documentStage)
        : surface}
      <TransientMessage
        message={error}
        role="alert"
        className="fc-notice fc-error"
      />
    </>
  );
};
