import { t } from "@fcboard/fcboard/i18n";
import {
  CaptureUpdateAction,
  convertToFcboardElements,
} from "@fcboard/fcboard";
import { getCommonBounds, newElementWith } from "@fcboard/element";
import {
  DEFAULT_ELEMENT_PROPS,
  FONT_FAMILY,
  MIN_ZOOM,
  getFontString,
  getLineHeight,
} from "@fcboard/common";
import { measureText } from "@fcboard/element/textMeasurements";
import { pointFrom } from "@fcboard/math";

import type { FcboardElementSkeleton } from "@fcboard/element/transform";

import type {
  FcboardElement,
  FcboardTextElement,
} from "@fcboard/element/types";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { classroomCommands } from "./commands";
import { currentSettings } from "./settings";
import {
  handwritingElements,
  inkLineHeight,
  inkLines,
  supportsHandwriting,
} from "./handwriting";
import {
  findContentPosition,
  findVisibleContentPosition,
  NoVisibleSpaceError,
} from "./placement";
import { hasResultPages, writeResultPage } from "./resultPages";
import { answerFontSize, layoutBoardText } from "./textLayout";

import type { TextPlacement } from "./textLayout";

import type { Settings } from "./settings";

import type { InkStroke } from "./documents";

import type { Plot } from "./plotModel";

const toolbarClearance = (api: FcboardImperativeAPI) => {
  const state = api.getAppState();
  if (state.toolbarHidden) {
    return 16;
  }
  const toolbar = document.querySelector<HTMLElement>(
    `.fcboard[data-fcboard-id="${api.id}"] .fc-unified-toolbar`,
  );
  const rect = toolbar?.getBoundingClientRect();
  if (rect?.height) {
    return Math.max(16, state.height - rect.top + (state.offsetTop || 0) + 16);
  }
  return 84;
};

export const contentViewport = (api: FcboardImperativeAPI) => {
  const state = api.getAppState();
  const gap = 16 / state.zoom.value;
  return {
    left: -state.scrollX + gap,
    top: -state.scrollY + gap,
    right: -state.scrollX + (state.width || 1280) / state.zoom.value - gap,
    bottom:
      -state.scrollY +
      ((state.height || 720) - toolbarClearance(api)) / state.zoom.value,
  };
};

export const contentPosition = (
  api: FcboardImperativeAPI,
  preferred: { x: number; y: number },
  size: { width: number; height: number },
  excludeIds: readonly string[] = [],
) => {
  const state = api.getAppState();
  const zoom = state.zoom.value;
  const gap = 16 / zoom;
  return findContentPosition(
    preferred,
    size,
    {
      left: -state.scrollX + gap,
      top: -state.scrollY + gap,
      right: -state.scrollX + (state.width || 1280) / zoom - gap,
      bottom:
        -state.scrollY + ((state.height || 720) - toolbarClearance(api)) / zoom,
    },
    api
      .getSceneElements()
      .filter(
        (element) => !element.isDeleted && !excludeIds.includes(element.id),
      )
      .map((element) => {
        const [left, top, right, bottom] = getCommonBounds([element]);
        return { left, top, right, bottom };
      }),
    gap,
  );
};

export const insertionPoint = (
  api: FcboardImperativeAPI,
  size = { width: 300, height: 180 },
) => {
  const state = api.getAppState();
  const selected = api
    .getSceneElements()
    .filter((el) => state.selectedElementIds[el.id]);
  if (selected.length) {
    const region =
      state.activeTool.type === "lasso" ? state.whiteboardSelection : undefined;
    if (
      region?.elementIds.length ===
        Object.keys(state.selectedElementIds).length &&
      region?.elementIds.every((id) => state.selectedElementIds[id])
    ) {
      return contentPosition(
        api,
        { x: region.bounds.right + 24, y: region.bounds.top },
        size,
      );
    }
    const [, top, right] = getCommonBounds(selected);
    return contentPosition(api, { x: right + 24, y: top }, size);
  }
  return contentPosition(
    api,
    {
      x: -state.scrollX + state.width / state.zoom.value / 3,
      y: -state.scrollY + state.height / state.zoom.value / 3,
    },
    size,
  );
};

export const answerPosition = (
  api: FcboardImperativeAPI,
  source: readonly FcboardElement[],
  width = 120,
  boundsOverride?: readonly [number, number, number, number],
) => {
  const bounds = boundsOverride || getCommonBounds(source);
  if (!bounds.every(Number.isFinite)) {
    throw new Error(
      t("fcboard.selection_bounds_are_invalid_circle_the_writing_again"),
    );
  }
  const row = boundsOverride ? undefined : inkLines(source).at(-1);
  const state = api.getAppState();
  const left = -state.scrollX;
  const right = state.width / state.zoom.value - state.scrollX;
  const x = (row?.right ?? bounds[2]) + 16;
  const preferred =
    x + width < right - 16
      ? { x, y: row?.top ?? bounds[1] }
      : {
          x: Math.max(left + 16, Math.min(bounds[0], right - width - 16)),
          y: bounds[3] + 16,
        };
  return contentPosition(api, preferred, {
    width,
    height: row ? row.bottom - row.top : 32,
  });
};

const arrangeElements = <T extends FcboardElement>(
  api: FcboardImperativeAPI,
  elements: T[],
) => {
  if (!elements.length) {
    return elements;
  }
  const [left, top, right, bottom] = getCommonBounds(elements);
  const position = contentPosition(
    api,
    { x: left, y: top },
    { width: right - left, height: bottom - top },
  );
  return elements.map((element) => ({
    ...element,
    x: element.x + position.x - left,
    y: element.y + position.y - top,
  }));
};

export const revealNewContent = (
  api: FcboardImperativeAPI,
  elements: readonly FcboardElement[],
  context?: readonly FcboardElement[],
) => {
  if (!elements.length) {
    return;
  }
  const state = api.getAppState();
  const [left, top, right, bottom] = getCommonBounds(elements);
  const zoom = state.zoom.value;
  const clearance = toolbarClearance(api);
  if (
    left >= -state.scrollX &&
    top >= -state.scrollY &&
    right <= -state.scrollX + state.width / zoom &&
    bottom <= -state.scrollY + (state.height - clearance) / zoom
  ) {
    return;
  }
  const selected =
    context ||
    api
      .getSceneElements()
      .filter((element) => state.selectedElementIds[element.id]);
  api.scrollToContent?.([...selected, ...elements], {
    fitToContent: true,
    minZoom: context?.length === 0 ? MIN_ZOOM : Math.min(0.5, zoom),
    maxZoom: zoom,
    animate: true,
    canvasOffsets: { top: 16, right: 16, bottom: clearance, left: 16 },
  });
};

export const insertElements = (
  api: FcboardImperativeAPI,
  skeletons: FcboardElementSkeleton[],
  replaceIds: string[] = [],
  arrange = false,
) => {
  let elements = convertToFcboardElements(
    skeletons.map((element) => ({
      ...element,
      customData: { ...element.customData, fcGenerated: true },
    })),
  );
  if (arrange) {
    elements = arrangeElements(api, elements);
  }
  api.updateScene({
    elements: [
      ...api.getSceneElements().filter((el) => !replaceIds.includes(el.id)),
      ...elements,
    ],
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  if (arrange) {
    revealNewContent(api, elements);
  }
  return elements.map((el) => el.id);
};

/** Programmatic selection must publish groups too, or the editor draws every part's box. */
export const objectSelection = (elements: readonly FcboardElement[]) => ({
  selectedElementIds: Object.fromEntries(
    elements.map((element) => [element.id, true as const]),
  ),
  selectedGroupIds: Object.fromEntries(
    elements.flatMap((element) => {
      const group = element.groupIds.at(-1);
      return group ? [[group, true]] : [];
    }),
  ),
  editingGroupId: null,
  selectedLinearElement: null,
  whiteboardSelection: undefined,
});

export const insertText = (
  api: FcboardImperativeAPI,
  text: string,
  position?: { x: number; y: number },
  customData?: Record<string, unknown>,
  styleSource?: readonly FcboardElement[],
  presentation: Settings["answerStyle"] = currentSettings().answerStyle,
  placement: TextPlacement & {
    groupId?: string;
    textOnly?: boolean;
    keepOnBoard?: boolean;
    sourceUpdates?: readonly { id: string; data: Record<string, unknown> }[];
    matchFontOf?: readonly FcboardTextElement[];
  } = {},
): string[] => {
  const state = api.getAppState();
  const viewport = contentViewport(api);
  const sourceBounds = styleSource?.length
    ? getCommonBounds(styleSource)
    : undefined;
  let bounds =
    sourceBounds && sourceBounds.every(Number.isFinite)
      ? {
          left: Math.max(sourceBounds[0], placement.bounds?.left ?? -Infinity),
          top: Math.max(sourceBounds[1], placement.bounds?.top ?? -Infinity),
          right: Math.min(sourceBounds[2], placement.bounds?.right ?? Infinity),
          bottom: Math.min(
            sourceBounds[3],
            placement.bounds?.bottom ?? Infinity,
          ),
        }
      : placement.bounds;
  if (placement.mode === "inline" && styleSource?.length) {
    const last = inkLines(styleSource).at(-1);
    if (last) {
      bounds = {
        ...last,
        left: Math.max(last.left, bounds?.left ?? -Infinity),
        right: Math.min(last.right, bounds?.right ?? Infinity),
      };
    }
  }
  const gap = bounds
    ? Math.min(
        16 / state.zoom.value,
        Math.max(2 / state.zoom.value, (bounds.bottom - bounds.top) * 0.3),
      )
    : 16 / state.zoom.value;
  placement = { ...placement, bounds };
  position ||= bounds
    ? { x: bounds.left, y: bounds.bottom + gap }
    : { x: viewport.left, y: viewport.top };
  if (![position.x, position.y].every(Number.isFinite)) {
    throw new Error(
      t("fcboard.selection_bounds_are_invalid_circle_the_writing_again"),
    );
  }
  const textSource = styleSource?.find((element) => element.type === "text");
  const inkSource = styleSource?.find((element) => element.type === "freedraw");
  const source = textSource || inkSource;
  const inkOutput =
    !placement.textOnly &&
    (presentation === "handwritten" ||
      (presentation === "match" && !!inkSource)) &&
    supportsHandwriting(text);
  const sourceSize =
    textSource?.type === "text"
      ? textSource.fontSize
      : inkSource && styleSource
      ? Math.min(
          inkLineHeight(styleSource, 1 / state.zoom.value),
          bounds && placement.sourceLines
            ? (bounds.bottom - bounds.top) / placement.sourceLines
            : Infinity,
        ) / (inkOutput ? 1.25 : 1)
      : (state.currentItemFontSize || 24) / state.zoom.value;
  const fontFamily =
    presentation === "handwritten"
      ? FONT_FAMILY.Excalifont
      : presentation === "text"
      ? FONT_FAMILY.Helvetica
      : textSource?.type === "text"
      ? textSource.fontFamily
      : inkSource
      ? FONT_FAMILY.Excalifont
      : state.currentItemFontFamily || FONT_FAMILY.Helvetica;
  const writtenHeight = inkSource?.customData?.fcWrittenHeight;
  const sourceFontSize =
    placement.fontSize ??
    (placement.mode === "replace" && inkSource && bounds
      ? inkSource.customData?.fcWrittenGroup && styleSource
        ? (typeof writtenHeight === "number" &&
          Number.isFinite(writtenHeight) &&
          writtenHeight > 0
            ? writtenHeight
            : inkLineHeight(styleSource, 1 / state.zoom.value)) /
          (inkOutput ? 1.25 : getLineHeight(fontFamily))
        : Math.max(1, bounds.bottom - bounds.top) /
          (Math.max(1, text.split("\n").length) * getLineHeight(fontFamily))
      : answerFontSize(
          sourceSize * (inkSource ? 0.9 : 1),
          state.zoom.value,
          placement.mode,
          placement.role,
        ));
  const size =
    placement.matchFontOf?.reduce(
      (smallest, element) => Math.min(smallest, element.fontSize),
      sourceFontSize,
    ) ?? sourceFontSize;
  const excluded = new Set(
    placement.mode === "replace"
      ? styleSource?.map((element) => element.id)
      : [],
  );
  const obstacles = api
    .getSceneElements()
    .filter((element) => !element.isDeleted && !excluded.has(element.id))
    .map((element) => {
      const [left, top, right, bottom] = getCommonBounds([element]);
      return { left, top, right, bottom };
    });
  let elements: FcboardElement[] | undefined;
  const overflow =
    !placement.keepOnBoard &&
    hasResultPages(api) &&
    placement.mode !== "replace";
  for (
    let attempt = 0;
    attempt < (overflow ? 1 : inkOutput ? 48 : 24);
    attempt++
  ) {
    const layout = layoutBoardText(
      text,
      size * 0.9 ** attempt,
      fontFamily,
      viewport,
      obstacles,
      position,
      gap,
      inkOutput || overflow ? { ...placement, allowShrink: false } : placement,
    );
    if (!layout) {
      break;
    }
    const inline =
      placement.mode === "inline" &&
      bounds &&
      layout.y === Math.max(viewport.top, bounds.top) &&
      layout.x >= bounds.right + gap;
    const ink = inkOutput
      ? handwritingElements(placement.mode === "center" ? layout.text : text, {
          x: 0,
          y: 0,
          height: layout.fontSize * 1.25,
          color:
            source?.strokeColor || state.currentItemStrokeColor || "#000000",
          width:
            ((inkSource?.strokeWidth ||
              (((state.currentItemStrokeWidth ||
                DEFAULT_ELEMENT_PROPS.strokeWidth) /
                DEFAULT_ELEMENT_PROPS.strokeWidth) *
                4) /
                (window.devicePixelRatio || 1) /
                state.zoom.value) *
              layout.fontSize) /
            size,
          opacity: source?.opacity ?? state.currentItemOpacity ?? 100,
          maxWidth: inline
            ? Number.MAX_SAFE_INTEGER
            : viewport.right - layout.x,
          source: styleSource,
          customData,
        })
      : null;
    if (ink) {
      const [left, top, right, bottom] = getCommonBounds(ink);
      const centered = placement.mode === "center";
      const point = findVisibleContentPosition(
        centered
          ? {
              x: (viewport.left + viewport.right - (right - left)) / 2,
              y: (viewport.top + viewport.bottom - (bottom - top)) / 2,
            }
          : placement.mode === "column" && bounds
          ? {
              ...layout,
              x: Math.max(viewport.left, bounds.right - (right - left)),
            }
          : layout,
        { width: right - left, height: bottom - top },
        centered
          ? viewport
          : {
              ...viewport,
              left:
                placement.mode === "column" && bounds
                  ? Math.max(
                      viewport.left,
                      Math.min(bounds.left, bounds.right - (right - left)),
                    )
                  : layout.x,
              top: layout.y,
              ...(placement.mode === "column" && bounds
                ? {
                    right: Math.min(
                      viewport.right,
                      Math.max(bounds.right, viewport.left + right - left),
                    ),
                  }
                : {}),
              // Font metrics and stroke glyphs have different widths. Retry a
              // smaller inline result before allowing the glyphs to wrap below.
              ...(inline
                ? { bottom: Math.min(viewport.bottom, layout.y + bottom - top) }
                : {}),
            },
        obstacles,
        gap,
      );
      if (!point) {
        continue;
      }
      elements = ink.map((element) => ({
        ...element,
        x: element.x + point.x - left,
        y: element.y + point.y - top,
      }));
    } else {
      elements = convertToFcboardElements([
        {
          type: "text",
          ...layout,
          strokeColor: source?.strokeColor || state.currentItemStrokeColor,
          opacity: source?.opacity ?? state.currentItemOpacity ?? 100,
          textAlign:
            textSource?.type === "text"
              ? textSource.textAlign
              : state.currentItemTextAlign || "left",
          customData,
        },
      ]);
    }
    break;
  }
  if (
    !elements &&
    placement.keepOnBoard &&
    bounds &&
    placement.mode !== "absolute"
  ) {
    return insertText(
      api,
      text,
      placement.mode === "inline"
        ? { x: bounds.right + gap, y: bounds.top }
        : { x: bounds.left, y: bounds.bottom + gap },
      customData,
      styleSource,
      "text",
      {
        ...placement,
        mode: "absolute",
        fontSize: size,
      },
    );
  }
  if (!elements) {
    const moved = writeResultPage(api, styleSource || [], (target) =>
      insertText(
        target,
        text,
        position,
        customData,
        styleSource,
        presentation,
        placement,
      ),
    );
    if (moved) {
      return moved;
    }
    throw new NoVisibleSpaceError(
      t(
        "fcboard.there_is_not_enough_visible_space_leave_some_room_for_writing",
      ),
    );
  }
  const matched = placement.matchFontOf?.length
    ? new Map(
        placement.matchFontOf.map((element) => [
          element.id,
          element.versionNonce,
        ]),
      )
    : undefined;
  const fontSize =
    elements[0]?.type === "text" ? elements[0].fontSize : undefined;
  api.updateScene({
    elements: [
      ...api
        .getSceneElements()
        .filter((element) => !excluded.has(element.id))
        .map((element) => {
          if (
            element.type === "text" &&
            fontSize !== undefined &&
            fontSize < element.fontSize &&
            matched?.get(element.id) === element.versionNonce
          ) {
            const font = getFontString({
              fontFamily: element.fontFamily,
              fontSize,
            });
            return newElementWith(element, {
              fontSize,
              ...measureText(element.text, font, element.lineHeight),
            });
          }
          const update = placement.sourceUpdates?.find(
            (item) => item.id === element.id,
          );
          return update
            ? newElementWith(element, {
                customData: { ...element.customData, ...update.data },
                groupIds: placement.groupId
                  ? [...element.groupIds, placement.groupId]
                  : element.groupIds,
              })
            : element;
        }),
      ...elements.map((element) => ({
        ...element,
        groupIds: placement.groupId
          ? [...element.groupIds, placement.groupId]
          : element.groupIds,
        customData: { ...element.customData, fcGenerated: true },
      })),
    ],
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  return elements.map((element) => element.id);
};

export const drawAxes = async (
  api: FcboardImperativeAPI,
  selectionSource?: string,
) => {
  const origin = classroomCommands.has("document.insertion")
    ? { x: 60, y: 60 }
    : insertionPoint(api, { width: 450, height: 450 });
  const x = origin.x + 200;
  const y = origin.y + 200;
  const group = crypto.randomUUID();
  const color = api.getAppState().currentItemStrokeColor || "#000000";
  const shapes: FcboardElementSkeleton[] = [
    {
      type: "arrow",
      x: x - 200,
      y,
      points: [pointFrom(0, 0), pointFrom(410, 0)],
      endArrowhead: "arrow",
    },
    {
      type: "arrow",
      x,
      y: y + 200,
      points: [pointFrom(0, 0), pointFrom(0, -410)],
      endArrowhead: "arrow",
    },
    {
      type: "text",
      x: x + 212,
      y: y - 10,
      text: "x",
      fontSize: 16,
      fontFamily: 2,
    },
    {
      type: "text",
      x: x + 10,
      y: y - 218,
      text: "y",
      fontSize: 16,
      fontFamily: 2,
    },
    {
      type: "text",
      x: x + 6,
      y: y + 6,
      text: "0",
      fontSize: 14,
      fontFamily: 2,
    },
  ];
  for (let tick = -4; tick <= 4; tick++) {
    if (!tick) {
      continue;
    }
    shapes.push(
      {
        type: "line",
        x: x + tick * 40,
        y,
        points: [pointFrom(0, 0), pointFrom(0, -5)],
      },
      {
        type: "text",
        x: x + tick * 40 - 5,
        y: y + 8,
        text: String(tick),
        fontSize: 12,
        fontFamily: 2,
      },
      {
        type: "line",
        x,
        y: y - tick * 40,
        points: [pointFrom(0, 0), pointFrom(5, 0)],
      },
      {
        type: "text",
        x: x + 8,
        y: y - tick * 40 - 8,
        text: String(tick),
        fontSize: 12,
        fontFamily: 2,
      },
    );
  }
  const objects = shapes.map((shape) => ({
    ...shape,
    id: crypto.randomUUID(),
    strokeColor: color,
    strokeWidth: 1.3,
    roughness: 0,
    groupIds: [group],
    customData: {
      fcAxes: { x, y, unit: 40 },
      fcSelectionSource: selectionSource,
    },
  }));
  if (classroomCommands.has("document.insertion")) {
    return classroomCommands.execute({
      name: "document.insertion",
      args: { id: group, shapes: objects },
    });
  }
  const ids = insertElements(api, objects);
  revealNewContent(
    api,
    api.getSceneElements().filter((element) => ids.includes(element.id)),
  );
  return ids;
};

export const selectedPlot = (
  api: FcboardImperativeAPI,
  ids?: readonly string[],
) => {
  const document = classroomCommands.read("document") as
    | { ink: InkStroke[]; selection?: string[] }
    | undefined;
  if (document) {
    const selectedIds = ids ?? document.selection;
    if (!selectedIds?.length) {
      return null;
    }
    const stroke = document.ink.find(
      (stroke) => selectedIds.includes(stroke.id) && stroke.plot,
    );
    if (!stroke?.plot) {
      return null;
    }
    return {
      plot: stroke.plot.plot,
      resourceId: stroke.resource?.id || stroke.plot.id,
      image:
        stroke.resource || (stroke.image && stroke.plot.renderer === "canvas")
          ? {
              x: stroke.anchor?.x ?? stroke.points[0][0],
              y: stroke.anchor?.y ?? stroke.points[0][1],
              width: stroke.resource?.width ?? stroke.imageWidth!,
              height: stroke.resource?.height ?? stroke.imageHeight!,
              angle: 0,
              color: stroke.color,
              strokeWidth: stroke.width,
              strokeStyle: stroke.strokeStyle,
            }
          : undefined,
      ids: document.ink
        .filter((item) => item.plot?.id === stroke.plot!.id)
        .map((item) => item.id),
      position: {
        x:
          stroke.plot.position.x +
          (stroke.anchor?.x ?? stroke.points[0][0]) -
          stroke.plot.origin.x,
        y:
          stroke.plot.position.y +
          (stroke.anchor?.y ?? stroke.points[0][1]) -
          stroke.plot.origin.y,
      },
    };
  }
  // Classroom checks selection on every change, including ordinary ink.
  // With no selection there is no reason to traverse a large page.
  const selection = ids ? undefined : api.getAppState().selectedElementIds;
  if (!ids?.length && (!selection || !Object.keys(selection).length)) {
    return null;
  }
  const elements = api.getSceneElements();
  const selected = elements.find(
    (el) =>
      (ids ? ids.includes(el.id) : selection?.[el.id]) && el.customData?.fcPlot,
  );
  const metadata = selected?.customData?.fcPlot;
  if (
    !selected ||
    !metadata ||
    typeof metadata.id !== "string" ||
    typeof metadata.plot?.expression !== "string" ||
    typeof metadata.plot.surface !== "boolean" ||
    !["x", "y", "z", "a", "b", "c", "range"].every((key) =>
      Number.isFinite(metadata.plot[key]),
    ) ||
    ![
      metadata.position?.x,
      metadata.position?.y,
      metadata.origin?.x,
      metadata.origin?.y,
    ].every(Number.isFinite)
  ) {
    return null;
  }
  return {
    plot: metadata.plot as Plot,
    resourceId: selected.customData?.fcInteractiveResource?.id || metadata.id,
    image:
      selected.type === "iframe" ||
      (selected.type === "image" && metadata.renderer === "canvas")
        ? {
            x: selected.x,
            y: selected.y,
            width: selected.width,
            height: selected.height,
            angle: selected.angle,
            color: selected.strokeColor,
            strokeWidth: selected.strokeWidth,
            strokeStyle: selected.strokeStyle,
          }
        : undefined,
    ids: elements
      .filter((el) => el.customData?.fcPlot?.id === metadata.id)
      .map((el) => el.id),
    position: {
      x: metadata.position.x + selected.x - metadata.origin.x,
      y: metadata.position.y + selected.y - metadata.origin.y,
    },
  };
};
