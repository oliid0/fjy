import {
  CaptureUpdateAction,
  getCommonBounds,
  newElementWith,
} from "@fcboard/element";

import type { FileId } from "@fcboard/element/types";
import type { FcboardElementSkeleton } from "@fcboard/element/transform";
import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { contentViewport, insertElements, selectedPlot } from "./board";
import { classroomCommands } from "./commands";
import { curveImage, functionColors, plotSize } from "./curveCanvas";
import { NoVisibleSpaceError } from "./placement";
import { fitPlot } from "./plotLayout";
import { writeResultPage } from "./resultPages";
import { standardGeometry } from "./standardCurve";

import type { InkStroke } from "./documents";
import type { ContentRect } from "./placement";
import type { Plot } from "./plotModel";

const standardImage: typeof import("./functionVisualization").functionGraphImage =
  (plot, color, stroke) =>
    curveImage(standardGeometry(plot), plot, color, stroke);

export const drawCurvePlot = (
  api: FcboardImperativeAPI,
  plot: Plot,
  position: { x: number; y: number },
  replaceIds: string[] = [],
  sourceSignature?: string,
  keepTool = false,
  sourceBounds?: ContentRect,
  sourceIds?: readonly string[],
  render: typeof standardImage = standardImage,
) => {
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
    render,
    sourceIds,
  );
};

export const insertPlot = (
  api: FcboardImperativeAPI,
  plot: Plot,
  skeletons: FcboardElementSkeleton[],
  position: { x: number; y: number },
  replaceIds: string[],
  sourceSignature?: string,
  keepTool = false,
  sourceBounds?: ContentRect,
  raster?: typeof import("./functionVisualization").functionGraphImage,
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
      ? raster(plot, first.strokeColor, {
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

/** Domain gestures keep the object's identity, transform, selection and style. */
export const updateCurvePlot = (
  api: FcboardImperativeAPI,
  plot: Plot,
  options: {
    ids?: readonly string[];
    preview?: boolean;
    fileId?: FileId;
    before?: InkStroke[];
    onError?: (error: unknown) => void;
  } = {},
  render: typeof standardImage = standardImage,
) => {
  const graph = selectedPlot(api, options.ids);
  if (!graph?.image) {
    return null;
  }
  const image = render(plot, graph.image.color, {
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
