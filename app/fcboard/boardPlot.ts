import {
  CaptureUpdateAction,
  getCommonBounds,
  newElementWith,
} from "@fcboard/element";
import { pointFrom } from "@fcboard/math";

import type { FcboardElement, FileId } from "@fcboard/element/types";
import type { FcboardElementSkeleton } from "@fcboard/element/transform";
import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { contentViewport, insertElements, selectedPlot } from "./board";
import { classroomCommands } from "./commands";
import { functionColors, functionGraphImage } from "./functionVisualization";
import { samplePlot, sampleInequality } from "./math";
import { NoVisibleSpaceError } from "./placement";
import { fitPlot } from "./plotLayout";
import { plotSize, project3D } from "./plotModel";
import { writeResultPage } from "./resultPages";

import type { InkStroke } from "./documents";
import type { ContentRect } from "./placement";
import type { Plot } from "./plotModel";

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
