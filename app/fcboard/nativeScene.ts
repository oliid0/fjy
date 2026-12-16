import { registerPlugin } from "@capacitor/core";
import rough from "roughjs/bin/rough";
import {
  applyDarkModeFilter,
  colorToHex,
  FRAME_STYLE,
  DEFAULT_REDUCED_GLOBAL_ALPHA,
} from "@fcboard/common";
import {
  getBoundTextElement,
  getSelectedElements,
  getCommonBounds,
  getElementAbsoluteCoords,
  getContainingFrame,
  isIframeLikeElement,
  getTargetFrame,
  shouldApplyFrameClip,
  isNonDeletedElement,
} from "@fcboard/element";
import { getFreeDrawSvgPath, ShapeCache } from "@fcboard/element/shape";
import {
  isFactoryBrush,
  factoryBrushSamples,
  factoryBrushAspect,
} from "@fcboard/element/factoryBrush";
import {
  isFactoryStroke,
  factoryInkDashes,
  factoryInkUnit,
} from "@fcboard/element/factoryInk";
import { factoryNibPath } from "@fcboard/element/factoryNib";
import { nativeInkGradient } from "@fcboard/element/nativeInkColor";
import {
  rainbowInkCoordinates,
  rainbowInkStops,
} from "@fcboard/element/rainbowInk";
import { getRenderOpacity } from "@fcboard/element/renderElement";
import { paintStaticScene } from "@fcboard/fcboard/renderer/staticScene";
import {
  backgroundImage,
  backgroundOpacity,
  backgroundSource,
  validWhiteboardBackground,
} from "@fcboard/fcboard/whiteboardBackground";

import type { FcboardElement } from "@fcboard/element/types";
import type { StaticSceneRenderConfig } from "@fcboard/fcboard/scene/types";
import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { classroomCommands } from "./commands";
import { encodeInkBytes } from "./nativeInkBytes";

type NativeNode = {
  id: string;
  order: string;
  version: number;
  nonce: number;
  through: number;
  ink: boolean;
  inline: boolean;
  inkBirth?: number;
  bounds: readonly number[];
  bitmap?: string;
  path?: string;
  strokePoints?: string;
  inkUnit?: number;
  centerline?: boolean;
  brush?: {
    samples: string;
    unit: number;
    angle: number;
    aspect: number;
    dash?: number;
    gap?: number;
    offset?: number;
  };
  nib?: string;
  transform?: number[];
  clip?: number[];
  color?: string;
  opacity?: number;
  strokeWidth?: number;
  dashes?: number[];
  dashOffset?: number;
  gradient?: {
    coordinates: readonly number[];
    colors: string[];
    positions: number[];
  };
};
const native = registerPlugin<{
  synchronize(options: {
    owner: string;
    epoch: number;
    revision: number;
    reset: boolean;
    waitForPresentation?: boolean;
    viewportWidth: number;
    x: number;
    y: number;
    width: number;
    height: number;
    zoom: number;
    scrollX: number;
    scrollY: number;
    eraseThrough: number;
    payload: string;
    backgroundColor?: string;
    selectionIds: string[];
    selectionKey: string;
    selectionBounds?: number[];
    selectionThrough?: string;
    removals: string[];
    erasureRemovals: string[];
  }): Promise<void>;
  remove(options: { owner: string; epoch: number }): Promise<void>;
}>("FcboardNativeScene");

const nativeColor = (value: string) => {
  const hex = colorToHex(value);
  return hex?.length === 9
    ? `#${hex.slice(7)}${hex.slice(1, 7)}`
    : hex || value;
};

const packPoints = (points: readonly (readonly number[])[]) => {
  const values = new Float32Array(points.length * 2);
  for (let i = 0; i < points.length; i++) {
    values[2 * i] = points[i][0];
    values[2 * i + 1] = points[i][1];
  }
  return encodeInkBytes(values);
};

const pathEncoder = rough.generator();

/** Reuse editor geometry. Fonts, bound labels, images and complex fills use
 * the editor's offscreen renderer. Plain outlines need no PNG round trip. */
export const nativeSceneNode = (
  element: FcboardElement,
  config: StaticSceneRenderConfig,
  through = -1,
): NativeNode | undefined => {
  if (
    !isNonDeletedElement(element) ||
    !config.elementsMap.has(element.id) ||
    (element.customData?.fcWidget?.id &&
      config.renderConfig.gizmoPreviewIds?.has(element.customData.fcWidget.id))
  ) {
    return;
  }
  if (
    element.type === "text" &&
    element.containerId &&
    config.elementsMap.has(element.containerId)
  ) {
    return;
  }
  const label = getBoundTextElement(element, config.elementsMap);
  const bounds = getCommonBounds(label ? [element, label] : [element]);
  const base: NativeNode = {
    id: element.id,
    order: `${isIframeLikeElement(element) ? "~" : ""}${
      element.index || element.id
    }`,
    version: element.version,
    nonce: element.versionNonce,
    through,
    ink: element.type === "freedraw" && !element.locked,
    inline: !!(
      element.customData?.fcPlot?.renderer === "canvas" &&
      document.getElementById(`fc-inline-function-${element.id}`)
    ),
    bounds,
  };
  if (
    !label &&
    !element.frameId &&
    !element.link &&
    !element.customData?.fcPlot &&
    element.strokeStyle === "solid" &&
    element.strokeWidth > 0 &&
    config.appState.theme !== "dark" &&
    config.appState.openDialog?.name !== "elementLinkSelector" &&
    (element.type === "line" ||
      element.type === "rectangle" ||
      element.type === "diamond" ||
      element.type === "ellipse") &&
    (element.backgroundColor === "transparent" ||
      (element.type === "rectangle" &&
        element.strokeColor === "transparent" &&
        element.fillStyle === "solid"))
  ) {
    const drawing = ShapeCache.generateElementShape(element, null);
    const shapes = Array.isArray(drawing) ? drawing : [drawing];
    const filled = element.backgroundColor !== "transparent";
    const shape = shapes[0];
    const paths = shape?.sets.filter(
      (set) => set.type === (filled ? "fillPath" : "path"),
    );
    if (shapes.length === 1 && paths?.length === 1 && paths[0].ops.length) {
      const [x1, y1, x2, y2] = getElementAbsoluteCoords(
        element,
        config.elementsMap,
      );
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2;
      return {
        ...base,
        path: pathEncoder.opsToPath(paths[0]),
        transform: [cx, cy, cx - element.x, cy - element.y, element.angle],
        color: nativeColor(
          filled ? element.backgroundColor : element.strokeColor,
        ),
        strokeWidth: filled ? 0 : shape.options.strokeWidth,
        opacity: getRenderOpacity(
          element,
          null,
          config.renderConfig.elementsPendingErasure,
          config.renderConfig.pendingFlowchartNodes,
          1,
        ),
      };
    }
  }
  if (
    element.type === "freedraw" &&
    element.backgroundColor === "transparent"
  ) {
    const [x1, y1, x2, y2] = getElementAbsoluteCoords(
      element,
      config.elementsMap,
    );
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const factory = isFactoryStroke(element);
    const brush = isFactoryBrush(element);
    let brushGeometry: NativeNode["brush"];
    if (brush) {
      const samples = factoryBrushSamples(element);
      const coordinates = new Float32Array(samples.length * 3);
      for (let i = 0; i < samples.length; i++) {
        const { x, y, width } = samples[i];
        coordinates[3 * i] = x;
        coordinates[3 * i + 1] = y;
        coordinates[3 * i + 2] = width;
      }
      const unit = factoryInkUnit(element);
      const [dash, gap] =
        element.strokeStyle === "solid" ? [] : factoryInkDashes(element);
      brushGeometry = {
        samples: encodeInkBytes(coordinates),
        unit,
        angle: element.customData?.fcInk?.brushAngle || 0,
        aspect: factoryBrushAspect(element),
        ...(gap === undefined
          ? {}
          : {
              dash: dash || 2 * unit,
              gap,
              offset: element.customData?.fcInk?.dashOffset || 0,
            }),
      };
    }
    const gradient = nativeInkGradient(element);
    const rainbow = gradient ? null : rainbowInkCoordinates(element);
    const stops = gradient?.stops || (rainbow ? rainbowInkStops : undefined);
    const frame = getContainingFrame(element, config.elementsMap);
    const clipping = getTargetFrame(
      element,
      config.elementsMap,
      config.appState,
    );
    return {
      ...base,
      ...(brushGeometry
        ? { brush: brushGeometry }
        : factory && element.customData?.fcInk?.subpixel
        ? {
            strokePoints: packPoints(element.points),
            inkUnit: factoryInkUnit(element),
            centerline: element.customData.fcInk.centerline === true,
          }
        : { path: getFreeDrawSvgPath(element) }),
      nib: factory ? factoryNibPath(element) : "",
      transform: [
        cx,
        cy,
        (x2 - x1) / 2 - (element.x - x1),
        (y2 - y1) / 2 - (element.y - y1),
        element.angle,
      ],
      ...(clipping &&
      config.appState.frameRendering.enabled &&
      shouldApplyFrameClip(
        element,
        clipping,
        config.appState,
        config.elementsMap,
      )
        ? {
            clip: [
              clipping.x,
              clipping.y,
              clipping.width,
              clipping.height,
              FRAME_STYLE.radius / config.appState.zoom.value,
            ],
          }
        : {}),
      color: nativeColor(
        config.appState.theme === "dark"
          ? applyDarkModeFilter(element.strokeColor)
          : element.strokeColor,
      ),
      opacity: getRenderOpacity(
        element,
        frame,
        config.renderConfig.elementsPendingErasure,
        config.renderConfig.pendingFlowchartNodes,
        config.appState.openDialog?.name === "elementLinkSelector" &&
          !config.appState.selectedElementIds[element.id] &&
          !config.appState.hoveredElementIds[element.id]
          ? DEFAULT_REDUCED_GLOBAL_ALPHA
          : 1,
      ),
      strokeWidth: factory ? element.strokeWidth : 0,
      ...(factory && element.strokeStyle !== "solid"
        ? {
            dashes: factoryInkDashes(element),
            dashOffset: element.customData?.fcInk?.dashOffset || 0,
          }
        : {}),
      ...(stops
        ? {
            gradient: {
              coordinates: gradient?.coordinates || rainbow!,
              colors: stops.map((stop) => nativeColor(stop[1])),
              positions: stops.map((stop) => stop[0]),
            },
          }
        : {}),
    };
  }
  const state = config.appState;
  const margin = 32 / state.zoom.value;
  const left = Math.max(bounds[0] - margin, -state.scrollX);
  const top = Math.max(bounds[1] - margin, -state.scrollY);
  const right = Math.min(
    bounds[2] + margin,
    -state.scrollX + state.width / state.zoom.value,
  );
  const bottom = Math.min(
    bounds[3] + margin,
    -state.scrollY + state.height / state.zoom.value,
  );
  if (right <= left || bottom <= top) {
    return;
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(
    1,
    Math.ceil((right - left) * state.zoom.value * config.scale),
  );
  canvas.height = Math.max(
    1,
    Math.ceil((bottom - top) * state.zoom.value * config.scale),
  );
  try {
    paintStaticScene({
      ...config,
      canvas,
      rc: rough.canvas(canvas),
      visibleElements: [element],
      appState: {
        ...state,
        width: canvas.width / config.scale,
        height: canvas.height / config.scale,
        scrollX: -left,
        scrollY: -top,
        viewBackgroundColor: null,
        whiteboardBackground: undefined,
      },
      renderConfig: {
        ...config.renderConfig,
        renderGrid: false,
        pendingFlowchartNodes: null,
      },
    });
    return {
      ...base,
      bounds: [left, top, right, bottom],
      bitmap: canvas.toDataURL("image/png"),
    };
  } finally {
    canvas.width = canvas.height = 1;
  }
};

const background = (config: StaticSceneRenderConfig) => {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(config.appState.width * config.scale));
  canvas.height = Math.max(
    1,
    Math.round(config.appState.height * config.scale),
  );
  try {
    paintStaticScene({
      ...config,
      canvas,
      rc: rough.canvas(canvas),
      visibleElements: [],
      renderConfig: { ...config.renderConfig, pendingFlowchartNodes: null },
    });
    return canvas.toDataURL("image/png");
  } finally {
    canvas.width = canvas.height = 1;
  }
};

let epochSequence = Date.now();
const nextEpoch = () =>
  (epochSequence = Math.max(Date.now(), epochSequence + 1));

/** The display bridge consumes committed object deltas, never eraser MOVE points.
 * Android keeps its bitmap tiles through acknowledgements and editor idle time. */
export const createNativeSceneRenderer = (
  api: FcboardImperativeAPI,
  onError: (error: unknown) => void,
  onVisible?: (fallback: boolean) => void,
  deferWebPaintUntilFirstFrame = false,
) => {
  if (!api.onSceneMutation || !api.registerNativeSceneRenderer) {
    return;
  }
  let alive = true;
  let failed = false;
  let ready = false;
  let presented = false;
  let awaitingRender = false;
  let busy = false;
  let scheduled = false;
  let epoch = nextEpoch();
  let revision = 0;
  let reset = true;
  let view = "";
  let paint = "";
  let selection = "";
  let bg = "";
  let appliedBackgroundSource: string | undefined;
  let latest: StaticSceneRenderConfig | undefined;
  let eraseThrough = 0;
  let selectionThrough = "";
  const selectionWaiters = new Map<string, () => void>();
  const sources = new Map<string, FcboardElement>();
  const widgetSources = new Map<string, string>();
  // Configuration, retained pixels and transform start need the same expanded
  // selection. Menu/focus updates do not change frame children or bound text.
  type State = ReturnType<typeof api.getAppState>;
  let membership:
    | {
        selected: State["selectedElementIds"];
        elements: FcboardElement[];
        ids: string[];
        key: string;
      }
    | undefined;
  const selectionFor = (state: State) => {
    if (!membership || membership.selected !== state.selectedElementIds) {
      const elements = getSelectedElements(sources, state, {
        includeBoundTextElement: true,
        includeElementsInFrames: true,
      });
      const ids = elements.map((element) => element.id);
      membership = {
        selected: state.selectedElementIds,
        elements,
        ids,
        key: [...ids].sort().join("\u0000"),
      };
    }
    return membership;
  };
  const finished = new WeakMap<
    FcboardElement,
    { version: number; nonce: number; birth: number }
  >();
  const dirty = new Map<string, number>();
  const removals = new Map<string, number>();
  const bitmaps = new Set<string>();
  const fixedVectors = new Set<string>();
  const imageStates = new Map<string, { image: unknown; inline: boolean }>();
  const queue = () => {
    if (!scheduled && !busy && alive && !failed) {
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        void flush();
      });
    }
  };
  const stopMutations = api.onSceneMutation((updated, removed, through) => {
    if (updated.length || removed.length) {
      membership = undefined;
      awaitingRender = true;
    }
    for (const id of removed) {
      sources.delete(id);
      widgetSources.delete(id);
      dirty.delete(id);
      bitmaps.delete(id);
      fixedVectors.delete(id);
      removals.set(id, through ?? -1);
    }
    for (const element of updated) {
      if (element.isDeleted) {
        sources.delete(element.id);
        widgetSources.delete(element.id);
        dirty.delete(element.id);
        bitmaps.delete(element.id);
        fixedVectors.delete(element.id);
        removals.set(element.id, through ?? -1);
      } else {
        sources.set(element.id, element);
        const widget = element.customData?.fcWidget?.id;
        if (widget) {
          widgetSources.set(element.id, widget);
        } else {
          widgetSources.delete(element.id);
        }
        dirty.set(element.id, through ?? -1);
        removals.delete(element.id);
      }
      if (element.type === "text" && element.containerId) {
        dirty.set(element.containerId, -1);
      }
      if (element.type === "frame" || element.type === "magicframe") {
        for (const child of sources.values()) {
          if (child.frameId === element.id) {
            dirty.set(child.id, -1);
          }
        }
      }
    }
  });
  const deactivate = () => {
    ready = false;
    document.documentElement.classList.remove("fc-native-scene");
  };
  const flush = async () => {
    const config = latest;
    if (
      !alive ||
      failed ||
      busy ||
      awaitingRender ||
      !config ||
      (deferWebPaintUntilFirstFrame &&
        !presented &&
        api.getAppState().isLoading) ||
      !config.appState.width ||
      !config.appState.height ||
      !!config.renderConfig.projection ||
      classroomCommands.has("document.draw")
    ) {
      return;
    }
    busy = true;
    const stamp = epoch;
    try {
      const state = config.appState;
      const viewportWidth = innerWidth;
      const viewport = JSON.stringify([
        state.width,
        state.height,
        state.offsetLeft,
        state.offsetTop,
        state.scrollX,
        state.scrollY,
        state.zoom.value,
        config.scale,
        viewportWidth,
      ]);
      const changedView = viewport !== view;
      const selectionState = api.getAppState();
      const selected = ["selection", "lasso"].includes(
        selectionState.activeTool.type,
      )
        ? selectionState.whiteboardSelection
        : undefined;
      const members = selected ? selectionFor(selectionState) : undefined;
      const selectionIds = members?.ids ?? [];
      const selectionBounds =
        selected && selectionIds.length
          ? [
              selected.bounds.left,
              selected.bounds.top,
              selected.bounds.right,
              selected.bounds.bottom,
            ]
          : undefined;
      const selectedLayer = JSON.stringify([selectionIds, selectionBounds]);
      const pigment = JSON.stringify([
        state.theme,
        state.frameRendering,
        state.openDialog?.name === "elementLinkSelector"
          ? state.selectedElementIds
          : null,
        state.openDialog?.name === "elementLinkSelector"
          ? state.hoveredElementIds
          : null,
        api.getAppState().editingTextElement?.id,
        state.frameToHighlight?.id,
      ]);
      if (changedView || pigment !== paint || reset) {
        const recolor = pigment !== paint || reset;
        for (const id of sources.keys()) {
          // Android already indexes decoded scene-space paths at the new
          // camera. Only a viewport-dependent source needs re-encoding.
          if ((recolor || !fixedVectors.has(id)) && !dirty.has(id)) {
            dirty.set(id, -1);
          }
        }
      }
      for (const id of bitmaps) {
        const element = sources.get(id);
        if (element?.type === "image" && element.fileId) {
          const image = config.renderConfig.imageCache.get(element.fileId);
          const inline = !!(
            element.customData?.fcPlot?.renderer === "canvas" &&
            document.getElementById(`fc-inline-function-${id}`)
          );
          const previous = imageStates.get(id);
          if (previous?.image !== image || previous?.inline !== inline) {
            imageStates.set(id, { image, inline });
            dirty.set(id, -1);
          }
        }
      }
      const boardBackground =
        state.viewBackgroundColor &&
        validWhiteboardBackground(state.whiteboardBackground)
          ? state.whiteboardBackground
          : undefined;
      const rasterBackground =
        config.renderConfig.renderGrid || boardBackground?.pattern === 14;
      const source = boardBackground && backgroundSource(boardBackground);
      const backgroundKey = JSON.stringify([
        state.theme,
        state.viewBackgroundColor,
        boardBackground?.pattern,
        rasterBackground && [
          viewport,
          state.gridSize,
          state.gridStep,
          !!(boardBackground && backgroundImage(boardBackground)),
        ],
      ]);
      const backgroundChanged =
        reset ||
        backgroundKey !== bg ||
        source !== appliedBackgroundSource ||
        (!source && changedView);
      const activate = () => {
        if (latest?.renderConfig.projection) {
          return;
        }
        if (!ready) {
          ready = true;
          presented = true;
          document.documentElement.classList.add("fc-native-scene");
          stopRenderer.invalidate();
          onVisible?.(false);
        }
      };
      if (
        !dirty.size &&
        !removals.size &&
        !backgroundChanged &&
        !changedView &&
        !eraseThrough &&
        !selectionThrough &&
        selectedLayer === selection
      ) {
        activate();
        config.renderConfig.onGizmoRestored?.();
        return;
      }
      const nodes: string[] = [];
      const deleted = new Set(removals.keys());
      const erasureRemovals = [...removals].filter(
        ([, through]) => through > 0,
      );
      const updates = [...dirty].map(
        ([id, through]) => [id, through, sources.get(id)] as const,
      );
      const selectedGesture = selectionThrough;
      const erased = eraseThrough;
      let acknowledged = erasureRemovals.reduce(
        (maximum, [, through]) => Math.max(maximum, through),
        erased,
      );
      dirty.clear();
      removals.clear();
      selectionThrough = "";
      eraseThrough = 0;
      // Raster/encode large deltas in short slices. Edits that arrive in the
      // meantime belong to the next revision and retain their own erase sequence.
      let deadline = performance.now() + 8;
      for (const [id, through, source] of updates) {
        if (performance.now() >= deadline) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          if (!alive || stamp !== epoch) {
            return;
          }
          deadline = performance.now() + 8;
        }
        const node = source && nativeSceneNode(source, config, through);
        if (node) {
          const local = source && finished.get(source);
          if (
            local &&
            local.version === node.version &&
            local.nonce === node.nonce &&
            through < 0 &&
            !changedView &&
            !reset
          ) {
            node.inkBirth = local.birth;
          }
          // Include array/brush serialization in the slice budget. Drop the
          // expanded node once encoded, especially on a dense page reset.
          nodes.push(JSON.stringify(node));
          acknowledged = Math.max(acknowledged, node.through);
          if (sources.get(id) === source) {
            if (node.bitmap) {
              bitmaps.add(id);
            } else {
              bitmaps.delete(id);
            }
            if (
              !node.bitmap &&
              !node.clip &&
              !source?.frameId &&
              !source?.customData?.fcWidget
            ) {
              fixedVectors.add(id);
            } else {
              fixedVectors.delete(id);
            }
          }
        } else {
          deleted.add(id);
          fixedVectors.delete(id);
        }
      }
      const request = ++revision;
      const payload = [`"nodes":[${nodes.join(",")}]`];
      if (backgroundChanged && rasterBackground) {
        payload.push(`"background":${JSON.stringify(background(config))}`);
      } else if (backgroundChanged && source && boardBackground) {
        const pattern = {
          source: source.startsWith("data:")
            ? source
            : new URL(source, window.location.href).pathname.slice(1),
          opacity: backgroundOpacity(boardBackground),
        };
        payload.push(`"backgroundPattern":${JSON.stringify(pattern)}`);
      }
      await native.synchronize({
        owner: api.id,
        epoch: stamp,
        revision: request,
        reset,
        waitForPresentation: reset || !!config.renderConfig.onGizmoRestored,
        viewportWidth,
        x: state.offsetLeft,
        y: state.offsetTop,
        width: state.width,
        height: state.height,
        zoom: state.zoom.value,
        scrollX: state.scrollX,
        scrollY: state.scrollY,
        eraseThrough: acknowledged,
        selectionIds,
        selectionKey: members?.key ?? "",
        selectionBounds,
        selectionThrough: selectedGesture,
        payload: `{${payload.join(",")}}`,
        ...(backgroundChanged && !rasterBackground
          ? {
              backgroundColor: nativeColor(
                source && state.viewBackgroundColor && state.theme === "dark"
                  ? applyDarkModeFilter(state.viewBackgroundColor)
                  : state.viewBackgroundColor || "#ffffff",
              ),
            }
          : {}),
        removals: [...deleted],
        erasureRemovals: erasureRemovals.map(([id]) => id),
      });
      if (!alive || stamp !== epoch) {
        return;
      }
      selectionWaiters.get(selectedGesture)?.();
      selectionWaiters.delete(selectedGesture);
      reset = false;
      view = viewport;
      paint = pigment;
      selection = selectedLayer;
      bg = backgroundKey;
      appliedBackgroundSource = source;
      activate();
      config.renderConfig.onGizmoRestored?.();
    } catch (error) {
      if (alive && stamp === epoch) {
        failed = true;
        selectionWaiters.forEach((resolve) => resolve());
        selectionWaiters.clear();
        deactivate();
        void native.remove({ owner: api.id, epoch }).catch(() => {});
        stopRenderer.invalidate();
        onError(error);
      }
    } finally {
      busy = false;
      if (
        !latest?.renderConfig.projection &&
        (dirty.size ||
          removals.size ||
          eraseThrough ||
          selectionThrough ||
          latest !== config)
      ) {
        queue();
      }
    }
  };
  const stopRenderer = api.registerNativeSceneRenderer((config) => {
    const previousGizmo = latest?.renderConfig.gizmoPreviewIds;
    const nextGizmo = config.renderConfig.gizmoPreviewIds;
    if (previousGizmo !== nextGizmo) {
      for (const [id, widget] of widgetSources) {
        if (
          !!previousGizmo?.has(widget) !== !!nextGizmo?.has(widget) &&
          !dirty.has(id)
        ) {
          dirty.set(id, -1);
        }
      }
    }
    latest = config;
    awaitingRender = false;
    if (
      config.renderConfig.projection ||
      classroomCommands.has("document.draw")
    ) {
      selectionWaiters.forEach((resolve) => resolve());
      selectionWaiters.clear();
      deactivate();
      onVisible?.(true);
      return false;
    }
    queue();
    return !failed && (ready || (deferWebPaintUntilFirstFrame && !presented));
  });
  const stopDocument = classroomCommands.watch("document", () => {
    if (classroomCommands.has("document.draw")) {
      deactivate();
    }
    stopRenderer.invalidate();
  });
  const fonts = () => {
    for (const id of bitmaps) {
      dirty.set(id, -1);
    }
    queue();
  };
  document.fonts?.addEventListener?.("loadingdone", fonts);
  return {
    selectionFor,
    finishedInk(id: string, birth: number) {
      const element = sources.get(id);
      if (element) {
        finished.set(element, {
          version: element.version,
          nonce: element.versionNonce,
          birth,
        });
      }
    },
    acknowledgeSelection(gesture: string) {
      selectionThrough = gesture;
      const completed = new Promise<void>((resolve) =>
        selectionWaiters.set(gesture, resolve),
      );
      queue();
      return completed;
    },
    acknowledgeErase(sequence: number) {
      eraseThrough = Math.max(eraseThrough, sequence);
      queue();
    },
    reset() {
      if (!alive) {
        return;
      }
      selectionWaiters.forEach((resolve) => resolve());
      selectionWaiters.clear();
      selectionThrough = "";
      epoch = nextEpoch();
      reset = true;
      view = paint = selection = bg = "";
      appliedBackgroundSource = undefined;
      latest = undefined;
      eraseThrough = 0;
      // Keep the installed frame until synchronize atomically installs the next
      // epoch. Removing it exposes the transparent WebView between pages.
      dirty.clear();
      removals.clear();
      for (const id of sources.keys()) {
        dirty.set(id, -1);
      }
      stopRenderer.invalidate();
    },
    dispose() {
      if (!alive) {
        return;
      }
      alive = false;
      selectionWaiters.forEach((resolve) => resolve());
      selectionWaiters.clear();
      deactivate();
      stopMutations();
      stopDocument();
      stopRenderer();
      document.fonts?.removeEventListener?.("loadingdone", fonts);
      epoch = nextEpoch();
      void native.remove({ owner: api.id, epoch }).catch(() => {});
    },
  };
};
