import { t } from "@fcboard/fcboard/i18n";
import {
  CaptureUpdateAction,
  convertToFcboardElements,
} from "@fcboard/fcboard";
import { getCommonBounds, newElementWith } from "@fcboard/element";
import {
  DEFAULT_ELEMENT_PROPS,
  FONT_FAMILY,
  getFontString,
  getLineHeight,
} from "@fcboard/common";
import { measureText } from "@fcboard/element/textMeasurements";
import { pointFrom } from "@fcboard/math";

import type { FcboardElementSkeleton } from "@fcboard/element/transform";

import type {
  FcboardElement,
  FcboardTextElement,
  FileId,
} from "@fcboard/element/types";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { project3D, samplePlot, sampleInequality } from "./math";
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
import { fitPlot } from "./plotLayout";
import {
  functionColors,
  functionGraphImage,
  plotSize,
} from "./functionVisualization";

import type { TextPlacement } from "./textLayout";

import type { Settings } from "./settings";

import type { InkStroke } from "./documents";

import type { Plot } from "./math";
import type { ContentRect } from "./placement";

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
    minZoom: Math.min(0.5, zoom),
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
              left: placement.mode === "column" ? viewport.left : layout.x,
              top: layout.y,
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

export const drawPlot = (
  api: FcboardImperativeAPI,
  plot: Plot,
  position: { x: number; y: number },
  replaceIds: string[] = [],
  sourceSignature?: string,
  keepTool = false,
  sourceBounds?: ContentRect,
  sourceIds?: readonly string[],
) => {
  if (!plot.surface && !plot.relation) {
    const color = functionColors[0];
    return insertPlot(
      api,
      plot,
      [
        {
          type: "image",
          fileId: crypto.randomUUID() as FileId,
          status: "saved",
          scale: [1, 1],
          x: position.x - plotSize.width / 2,
          y: position.y - plotSize.height / 2,
          ...plotSize,
          strokeWidth: 2,
          strokeColor: color,
        },
      ],
      position,
      replaceIds,
      sourceSignature,
      keepTool,
      sourceBounds,
      true,
      sourceIds,
    );
  }
  const lines = samplePlot(plot);
  const scale = 200 / plot.range;
  const skeletons: FcboardElementSkeleton[] = [
    {
      type: "arrow",
      x: position.x - 220,
      y: position.y,
      points: [pointFrom(0, 0), pointFrom(450, 0)],
      roughness: 0,
      endArrowhead: "arrow",
    },
    {
      type: "arrow",
      x: position.x,
      y: position.y + 220,
      points: [pointFrom(0, 0), pointFrom(0, -450)],
      roughness: 0,
      endArrowhead: "arrow",
    },
    {
      type: "text",
      x: position.x + 230,
      y: position.y,
      text: "x",
      fontFamily: 2,
    },
    {
      type: "text",
      x: position.x + 8,
      y: position.y - 245,
      text: plot.surface ? "z" : "y",
      fontFamily: 2,
    },
    {
      type: "text",
      x: position.x - 220,
      y: position.y + 240,
      text: `${plot.equation ? `${plot.equation}\n` : ""}${
        plot.surface ? "z" : "y"
      } ${plot.relation || "="} ${plot.expression}`,
      fontSize: 18,
      fontFamily: 2,
    },
  ];
  if (plot.surface) {
    const start = project3D(-220, 0, 0);
    const delta = project3D(450, 0, 0);
    skeletons[0] = {
      type: "arrow",
      x: position.x + start[0],
      y: position.y + start[1],
      points: [pointFrom(0, 0), pointFrom(delta[0], delta[1])],
      roughness: 0,
      endArrowhead: "arrow",
    };
    const xLabel = project3D(245, 0, 0);
    skeletons[2] = {
      type: "text",
      x: position.x + xLabel[0],
      y: position.y + xLabel[1],
      text: "x",
      fontFamily: 2,
    };
    const yStart = project3D(0, -220, 0);
    const yDelta = project3D(0, 450, 0);
    const yLabel = project3D(0, 245, 0);
    skeletons.push(
      {
        type: "arrow",
        x: position.x + yStart[0],
        y: position.y + yStart[1],
        points: [pointFrom(0, 0), pointFrom(yDelta[0], yDelta[1])],
        roughness: 0,
        endArrowhead: "arrow",
      },
      {
        type: "text",
        x: position.x + yLabel[0],
        y: position.y + yLabel[1],
        text: "y",
        fontFamily: 2,
      },
    );
  } else {
    for (let tick = -4; tick <= 4; tick++) {
      if (!tick) {
        continue;
      }
      skeletons.push(
        {
          type: "text",
          x: position.x + tick * 50 - 8,
          y: position.y + 5,
          text: String((tick * plot.range) / 4),
          fontSize: 12,
          fontFamily: 2,
        },
        {
          type: "text",
          x: position.x + 5,
          y: position.y - tick * 50,
          text: String((tick * plot.range) / 4),
          fontSize: 12,
          fontFamily: 2,
        },
      );
    }
  }
  for (const polygon of sampleInequality(plot)) {
    const first = polygon[0];
    skeletons.push({
      type: "line",
      x: position.x + first[0] * scale,
      y: position.y + first[1] * scale,
      points: polygon.map(([x, y]) =>
        pointFrom((x - first[0]) * scale, (y - first[1]) * scale),
      ),
      roughness: 0,
      strokeWidth: 0,
      strokeColor: "#2563eb",
      backgroundColor: "#2563eb",
      fillStyle: "solid",
      opacity: 15,
    });
  }
  for (const line of lines) {
    const first = line[0];
    skeletons.push({
      type: "line",
      x: position.x + first[0] * scale,
      y: position.y + first[1] * scale,
      points: line.map((p) =>
        pointFrom((p[0] - first[0]) * scale, (p[1] - first[1]) * scale),
      ),
      roughness: 0,
      strokeColor: "#2563eb",
      strokeWidth: 2,
      strokeStyle:
        plot.relation === ">" || plot.relation === "<" ? "dashed" : "solid",
    });
  }
  return insertPlot(
    api,
    plot,
    skeletons,
    position,
    replaceIds,
    sourceSignature,
    keepTool,
    sourceBounds,
    false,
    sourceIds,
  );
};

const insertPlot = (
  api: FcboardImperativeAPI,
  plot: Plot,
  skeletons: FcboardElementSkeleton[],
  position: { x: number; y: number },
  replaceIds: string[],
  sourceSignature?: string,
  keepTool = false,
  sourceBounds?: ContentRect,
  raster = false,
  sourceIds?: readonly string[],
): string[] => {
  const documentLayout = classroomCommands.read("document.layout") as
    | {
        viewport: ContentRect;
        obstacles: (ContentRect & { id: string })[];
        scale: number;
      }
    | undefined;
  let fitted: ReturnType<typeof fitPlot>;
  try {
    fitted = fitPlot(
      skeletons,
      position,
      documentLayout?.viewport || contentViewport(api),
      documentLayout
        ? documentLayout.obstacles.filter(
            (obstacle) => !replaceIds.includes(obstacle.id),
          )
        : api
            .getSceneElements()
            .filter((element) => !replaceIds.includes(element.id))
            .map((element) => {
              const [left, top, right, bottom] = getCommonBounds([element]);
              return { left, top, right, bottom };
            }),
      8 / (documentLayout?.scale || api.getAppState().zoom.value),
      sourceBounds,
      true,
    );
  } catch (failure) {
    if (!(failure instanceof NoVisibleSpaceError)) {
      throw failure;
    }
    if (keepTool && sourceBounds && sourceIds?.length) {
      // On a full board keep the function with its author. Overlap is preferable
      // to moving the source and graph to an invisible background page.
      fitted = fitPlot(
        skeletons,
        position,
        documentLayout?.viewport || contentViewport(api),
        [],
        8 / (documentLayout?.scale || api.getAppState().zoom.value),
      );
    } else {
      const source = api
        .getSceneElements()
        .filter((element) => sourceIds?.includes(element.id));
      const moved = writeResultPage(api, source, (target) =>
        insertPlot(
          target,
          plot,
          skeletons,
          position,
          replaceIds,
          sourceSignature,
          keepTool,
          sourceBounds,
          raster,
          sourceIds,
        ),
      );
      if (moved) {
        return moved;
      }
      throw failure;
    }
  }
  const plotId = crypto.randomUUID();
  const shapes = fitted.shapes.map((shape) => {
    return {
      strokeColor: api.getAppState().currentItemStrokeColor,
      ...shape,
      id: crypto.randomUUID(),
      groupIds: [plotId],
      customData: {
        fcSelectionSource: sourceSignature,
        fcPlot: {
          id: plotId,
          ...(sourceIds?.length ? { sourceIds } : {}),
          plot,
          ...(raster ? { renderer: "canvas", layer: "floating" } : {}),
          position: fitted.center,
          origin: { x: shape.x || 0, y: shape.y || 0 },
        },
      },
    };
  });
  const first = shapes[0];
  const image =
    raster && first.type === "image"
      ? functionGraphImage(plot, first.strokeColor, {
          width: first.strokeWidth,
          scale: (first.width || plotSize.width) / plotSize.width,
        })
      : undefined;
  if (classroomCommands.has("document.plot")) {
    void classroomCommands.execute({
      name: "document.plot",
      args: { shapes, replaceIds, keepTool, image },
    });
    return shapes.map((shape) => shape.id);
  }
  if (image) {
    const shape = shapes[0];
    if (shape.type === "image" && shape.fileId) {
      api.addFiles([
        {
          id: shape.fileId,
          dataURL: image,
          mimeType: "image/png",
          created: Date.now(),
        },
      ]);
    }
  }
  const ids = insertElements(api, shapes, replaceIds);
  return ids;
};

export const selectedPlot = (
  api: FcboardImperativeAPI,
  ids?: readonly string[],
) => {
  const document = classroomCommands.read("document") as
    | { ink: InkStroke[]; selection: string[] }
    | undefined;
  if (document) {
    const stroke = document.ink.find(
      (stroke) =>
        (ids || document.selection).includes(stroke.id) && stroke.plot,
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
  const elements = api.getSceneElements();
  const selected = elements.find(
    (el) =>
      (ids
        ? ids.includes(el.id)
        : api.getAppState().selectedElementIds[el.id]) && el.customData?.fcPlot,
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

/** A graph is a normal selectable object, but its cached image must reflect
 * ordinary stroke edits before export or native compositing. */
export const styleFunctionPlots = (
  api: FcboardImperativeAPI,
  style: {
    color?: string;
    width?: number;
    strokeStyle?: FcboardElement["strokeStyle"];
  },
  ids?: ReadonlySet<string>,
) => {
  if (
    style.color === undefined &&
    style.width === undefined &&
    style.strokeStyle === undefined
  ) {
    return false;
  }
  const state = api.getAppState();
  const replacements = new Map<string, FcboardElement>();
  let graphs = 0;
  for (const element of api.getSceneElements()) {
    if (
      element.type !== "image" ||
      element.locked ||
      !(ids ? ids.has(element.id) : state.selectedElementIds[element.id]) ||
      element.customData?.fcPlot?.renderer !== "canvas"
    ) {
      continue;
    }
    graphs++;
    const strokeColor = style.color ?? element.strokeColor;
    const strokeWidth = style.width ?? element.strokeWidth;
    const strokeStyle = style.strokeStyle ?? element.strokeStyle;
    if (
      strokeColor === element.strokeColor &&
      strokeWidth === element.strokeWidth &&
      strokeStyle === element.strokeStyle
    ) {
      continue;
    }
    const fileId = crypto.randomUUID() as FileId;
    api.addFiles([
      {
        id: fileId,
        dataURL: functionGraphImage(
          element.customData.fcPlot.plot,
          strokeColor,
          {
            width: strokeWidth,
            strokeStyle,
            scale: element.width / plotSize.width,
          },
        ),
        mimeType: "image/png",
        created: Date.now(),
      },
    ]);
    replacements.set(
      element.id,
      newElementWith(element, {
        fileId,
        strokeColor,
        strokeWidth,
        strokeStyle,
      }),
    );
  }
  if (replacements.size) {
    api.updateScene({
      elements: api
        .getSceneElements()
        .map((element) => replacements.get(element.id) || element),
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  }
  return (
    graphs > 0 &&
    (ids
      ? ids.size
      : Object.keys(state.selectedElementIds).filter(
          (id) => state.selectedElementIds[id],
        ).length) === graphs
  );
};

/** Domain gestures keep the object's identity, transform, selection and style. */
export const updateFunctionGraph = (
  api: FcboardImperativeAPI,
  plot: Plot,
  options: {
    ids?: readonly string[];
    preview?: boolean;
    fileId?: FileId;
    before?: InkStroke[];
    onError?: (error: unknown) => void;
  } = {},
) => {
  const graph = selectedPlot(api, options.ids);
  if (!graph?.image) {
    return null;
  }
  const image = functionGraphImage(plot, graph.image.color, {
    width: graph.image.strokeWidth,
    strokeStyle: graph.image.strokeStyle,
    scale: graph.image.width / plotSize.width,
  });
  if (classroomCommands.has("document.plot.update")) {
    void classroomCommands
      .execute({
        name: "document.plot.update",
        args: {
          ids: graph.ids,
          plot,
          image,
          remember: !options.preview,
          before: options.before,
        },
      })
      .catch((failure) => {
        if (options.onError) {
          options.onError(failure);
        } else {
          api.updateScene({
            appState: {
              errorMessage:
                failure instanceof Error ? failure.message : String(failure),
            },
          });
        }
      });
  } else {
    const selected = api
      .getSceneElements()
      .find((element) => graph.ids.includes(element.id));
    if (
      !selected ||
      (selected.type !== "image" && selected.type !== "iframe")
    ) {
      return null;
    }
    const fileId = options.fileId || (crypto.randomUUID() as FileId);
    const previous = api.getFiles()[fileId];
    api.addFiles([
      {
        id: fileId,
        dataURL: image,
        mimeType: "image/png",
        created: previous?.created ?? Date.now(),
        version: (previous?.version ?? 0) + 1,
      },
    ]);
    api.updateScene({
      elements: api.getSceneElements().map((element) =>
        element.type === "image" && element.id === selected.id
          ? newElementWith(element, {
              fileId,
              customData: {
                ...element.customData,
                fcPlot: {
                  ...element.customData!.fcPlot,
                  plot,
                },
              },
            })
          : element,
      ),
      captureUpdate: options.preview
        ? CaptureUpdateAction.EVENTUALLY
        : CaptureUpdateAction.IMMEDIATELY,
    });
  }
  return { ...graph, plot };
};
