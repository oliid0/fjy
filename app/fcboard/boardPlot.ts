import { CaptureUpdateAction, newElementWith } from "@fcboard/element";
import { pointFrom } from "@fcboard/math";

import type { FcboardElement, FileId } from "@fcboard/element/types";
import type { FcboardElementSkeleton } from "@fcboard/element/transform";
import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { functionGraphImage } from "./functionVisualization";
import { samplePlot, sampleInequality } from "./math";
import { drawCurvePlot, insertPlot, updateCurvePlot } from "./plotInsertion";
import { plotSize, project3D } from "./plotModel";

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
    return drawCurvePlot(
      api,
      plot,
      position,
      replaceIds,
      sourceSignature,
      keepTool,
      sourceBounds,
      sourceIds,
      functionGraphImage,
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
    undefined,
    sourceIds,
  );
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

export const updateFunctionGraph = (
  api: FcboardImperativeAPI,
  plot: Plot,
  options?: Parameters<typeof updateCurvePlot>[2],
) => updateCurvePlot(api, plot, options, functionGraphImage);
