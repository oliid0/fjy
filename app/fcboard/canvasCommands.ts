import { Capacitor } from "@capacitor/core";
import { flushSync } from "react-dom";
import { t } from "@fcboard/fcboard/i18n";
import { Fonts } from "@fcboard/fcboard/fonts/Fonts";
import {
  CaptureUpdateAction,
  convertToFcboardElements,
} from "@fcboard/fcboard";
import {
  getCommonBounds,
  newElementWith,
  newIframeElement,
} from "@fcboard/element";
import { validateInteractiveResource } from "@fcboard/fcboard/interactiveHtml";
import { FONT_FAMILY, sceneCoordsToViewportCoords } from "@fcboard/common";
import { switchWhiteboardPen } from "@fcboard/fcboard/whiteboardPen";
import { eraseSceneRegion } from "@fcboard/fcboard/eraser/stroke";
import { pointFrom } from "@fcboard/math";
import { getNormalizedZoom } from "@fcboard/fcboard/scene";
import { getStateForPinch } from "@fcboard/fcboard/scene/zoom";

import type { GlobalPoint } from "@fcboard/math";

import type { ActionName } from "@fcboard/fcboard/actions/types";

import type { FcboardImperativeAPI, UIOptions } from "@fcboard/fcboard/types";

import type { FcboardElement } from "@fcboard/element/types";

import { isBoardPinned } from "./selectionCapabilities";
import { boardContext, selectedBoardElements } from "./ai";
import {
  insertElements,
  insertText,
  revealNewContent,
  contentViewport,
  objectSelection,
} from "./board";
import { captureRegion, Classroom as NativeClassroom } from "./native";
import { insertGeneratedImage } from "./imageGeneration";
import { documentStrokeBounds } from "./documents";
import {
  alignmentOffset,
  resizeAnchor,
  transformBoardElement,
} from "./canvasTransform";
import { classroomCommands, commandObjectIds } from "./commands";
import { LessonCanvas, validateLesson } from "./lesson";
import {
  inkCoordinates,
  inkRegion,
  inkStrokeStyle,
  prepareInkWriting,
  placeInkWriting,
} from "./inkWriting";
import { handwritingText, inkLineHeight } from "./handwriting";
import { freeGroupOffset } from "./placement";
import { resourcePlacement } from "./resourcePlacement";
import { shrinkBoardErasure } from "./insertionWritingTables";
import { registerResourceCommands } from "./resourceControls";
import { registerLanguageCommands } from "./languageCommands";
import { isToolWindow, openToolWindow } from "./toolWindows";
import { registerPenAgent } from "./penAgent";
import { inkAssistMode } from "./inkRecognition";
import {
  configureCanvas,
  readCanvasConfiguration,
} from "./canvasConfiguration";

import type { InkStroke } from "./documents";
import type { ContentRect } from "./placement";

const actions = new Set<ActionName>([
  "undo",
  "redo",
  "selectAll",
  "duplicateSelection",
  "group",
  "ungroup",
  "sendBackward",
  "bringForward",
  "sendToBack",
  "bringToFront",
  "zoomIn",
  "zoomOut",
  "zoomToFit",
  "zoomToFitSelection",
  "resetZoom",
  "toggleFullScreen",
  "gridMode",
  "objectsSnapMode",
  "zenMode",
  "flipHorizontal",
  "flipVertical",
  "alignTop",
  "alignBottom",
  "alignLeft",
  "alignRight",
  "alignVerticallyCentered",
  "alignHorizontallyCentered",
  "distributeHorizontally",
  "distributeVertically",
  "copy",
  "cut",
  "copyAsPng",
  "copyAsSvg",
  "copyText",
  "copyStyles",
  "pasteStyles",
  "bindText",
  "unbindText",
  "increaseFontSize",
  "decreaseFontSize",
  "toggleElementLock",
  "unlockAllElements",
  "setFrameAsActiveTool",
  "wrapSelectionInFrame",
  "selectAllElementsInFrame",
  "removeAllElementsFromFrame",
  "toggleLassoTool",
  "toggleHandTool",
  "toggleEraserTool",
  "cropEditor",
  "autoResize",
  "searchMenu",
  "stats",
]);
export const registerCanvasCommands = (
  api: FcboardImperativeAPI,
  inkProfile: () => UIOptions["inkProfile"] = () => undefined,
) => {
  const animations = new Set<LessonCanvas>();
  const configurations = new Set<AbortController>();
  const erase = (
    before: readonly FcboardElement[],
    next: readonly FcboardElement[],
  ) =>
    api.updateScene({
      elements: shrinkBoardErasure(before, next),
      appState: {
        selectedElementIds: {},
        selectedGroupIds: {},
        whiteboardSelection: undefined,
        selectedLinearElement: null,
      },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  const objectIds = (value: unknown, allowEmpty = false) => {
    const all = api.getSceneElements();
    const ids = commandObjectIds(value, all, allowEmpty);
    const key = (element: FcboardElement) =>
      element.customData?.fcWidget?.id ||
      element.customData?.fcInsertion?.id ||
      element.customData?.fcPlot?.id ||
      element.customData?.fcWrittenGroup;
    const groups = new Set(
      all
        .filter((element) => ids.has(element.id))
        .map(key)
        .filter(Boolean),
    );
    for (const element of all) {
      if (groups.has(key(element))) {
        ids.add(element.id);
      }
    }
    return ids;
  };
  const moveOffset = (
    elements: readonly FcboardElement[],
    ids: Set<string>,
    dx: number,
    dy: number,
  ) => {
    const box = (element: FcboardElement) => {
      const [left, top, right, bottom] = getCommonBounds([element]);
      return { left, top, right, bottom };
    };
    return freeGroupOffset(
      elements.filter((item) => ids.has(item.id)).map(box),
      dx,
      dy,
      contentViewport(api),
      elements.filter((item) => !ids.has(item.id)).map(box),
      8 / api.getAppState().zoom.value,
    );
  };
  const inspectScene = (offset = 0, end?: number) => {
    const document = classroomCommands.read("document") as
      | {
          id?: string;
          name?: string;
          page?: number;
          tool?: string;
          pen?: {
            color: string;
            penWidth: number;
            fontSize: number;
            opacity: number;
          };
          selection?: string[];
          configuration?: ReturnType<typeof readCanvasConfiguration>;
          ink?: InkStroke[];
        }
      | undefined;
    if (document) {
      const layout = classroomCommands.read("document.layout") as
        | { scale: number; viewport: ContentRect }
        | undefined;
      const ink = document.ink || [];
      return {
        target: {
          kind: "document",
          id: document.id,
          name: document.name,
          page: document.page,
        },
        coordinates: "document",
        viewport: layout?.viewport,
        scale: layout?.scale,
        revision: classroomCommands.revision,
        tool: document.tool,
        styles: document.pen,
        ...(document.configuration
          ? { configuration: document.configuration }
          : {}),
        fonts: FONT_FAMILY,
        selection: document.selection || [],
        total: ink.length,
        truncated: ink.length > 300,
        elements: ink.slice(offset, end).map((stroke) => {
          const bounds = documentStrokeBounds(stroke);
          return {
            id: stroke.id,
            type: stroke.resource
              ? "iframe"
              : stroke.text
              ? "text"
              : stroke.image
              ? "image"
              : "freedraw",
            bounds: [bounds.left, bounds.top, bounds.right, bounds.bottom],
            text: stroke.resource?.title || stroke.text,
            interactive: stroke.resource ? true : undefined,
            locked: stroke.locked,
            color: stroke.color,
            width: stroke.width,
            fontSize: stroke.fontSize,
            fontFamily: stroke.fontFamily,
            opacity: stroke.opacity,
            tutorId: stroke.commandId,
            drawing: stroke.drawing,
            name: stroke.agentName,
            widget: stroke.widget
              ? { id: stroke.widget.id, kind: stroke.widget.kind }
              : undefined,
            insertion: stroke.insertion
              ? { id: stroke.insertion.id, kind: stroke.insertion.kind }
              : undefined,
            plot: stroke.plot
              ? { id: stroke.plot.id, expression: stroke.plot.plot.expression }
              : undefined,
            lessonId: stroke.lesson,
          };
        }),
      };
    }
    const state = api.getAppState();
    const elements = api
      .getSceneElements()
      .filter((element) => !element.isDeleted);
    return {
      target: {
        kind: "whiteboard",
        id:
          (classroomCommands.read("boards") as { active?: string } | undefined)
            ?.active || api.id,
      },
      coordinates: "scene",
      viewport: contentViewport(api),
      scale: state.zoom.value,
      revision: classroomCommands.revision,
      tool: state.activeTool?.type,
      styles: {
        color: state.currentItemStrokeColor,
        background: state.currentItemBackgroundColor,
        width: state.currentItemStrokeWidth,
        fontSize: state.currentItemFontSize,
        fontFamily: state.currentItemFontFamily,
        opacity: state.currentItemOpacity,
        textAlign: state.currentItemTextAlign,
      },
      configuration: readCanvasConfiguration(api, inkProfile()),
      fonts: FONT_FAMILY,
      selection: selectedBoardElements(api).map((element) => element.id),
      total: elements.length,
      truncated: elements.length > 300,
      elements: elements.slice(offset, end).map((element) => ({
        id: element.id,
        type: element.type,
        bounds: getCommonBounds([element]),
        text:
          element.type === "text"
            ? element.text
            : element.customData?.fcWrittenText ||
              element.customData?.fcInteractiveResource?.title,
        color: element.strokeColor,
        background: element.backgroundColor,
        width: element.strokeWidth,
        strokeStyle: element.strokeStyle,
        fillStyle: element.fillStyle,
        groupIds: element.groupIds.length ? element.groupIds : undefined,
        locked: element.locked || undefined,
        writtenGroup: element.customData?.fcWrittenGroup,
        fontSize: element.type === "text" ? element.fontSize : undefined,
        fontFamily: element.type === "text" ? element.fontFamily : undefined,
        opacity: element.opacity,
        tutorId: element.customData?.fcTutorId,
        drawing: element.customData?.fcDrawing,
        name: element.customData?.fcAgentName,
        widget: element.customData?.fcWidget
          ? {
              id: element.customData.fcWidget.id,
              kind: element.customData.fcWidget.kind,
            }
          : undefined,
        insertion: element.customData?.fcInsertion
          ? {
              id: element.customData.fcInsertion.id,
              kind: element.customData.fcInsertion.kind,
            }
          : undefined,
        plot: element.customData?.fcPlot
          ? {
              id: element.customData.fcPlot.id,
              expression: element.customData.fcPlot.plot.expression,
            }
          : undefined,
        lessonId: element.customData?.fcLessonId,
        interactive: element.customData?.fcInteractiveResource
          ? true
          : undefined,
      })),
    };
  };
  const inspect = (args: Record<string, unknown> = {}) => {
    if (
      (args.query !== undefined &&
        (typeof args.query !== "string" || args.query.length > 200)) ||
      (args.offset !== undefined &&
        (!Number.isInteger(args.offset) || Number(args.offset) < 0)) ||
      (args.limit !== undefined &&
        (!Number.isInteger(args.limit) ||
          Number(args.limit) < 1 ||
          Number(args.limit) > 300))
    ) {
      throw new Error(t("fcboard.invalid_ai_command_please_try_again"));
    }
    const offset = Number(args.offset || 0);
    const limit = Number(args.limit || 300);
    if (!args.query && args.ids === undefined) {
      const state = inspectScene(offset, offset + limit);
      return { ...state, offset, truncated: offset + limit < state.total };
    }
    const state = inspectScene();
    const ids =
      args.ids === undefined
        ? undefined
        : commandObjectIds(args.ids, state.elements, true);
    const query =
      typeof args.query === "string" ? args.query.toLocaleLowerCase() : "";
    const elements = state.elements.filter(
      (element) =>
        (!ids || ids.has(element.id)) &&
        (!query ||
          [
            element.id,
            element.type,
            element.text,
            element.name,
            element.drawing?.name,
            element.drawing?.part,
            element.widget?.kind,
            element.insertion?.kind,
            element.plot?.expression,
          ].some(
            (text) =>
              typeof text === "string" &&
              text.toLocaleLowerCase().includes(query),
          )),
    );
    return {
      ...state,
      total: elements.length,
      offset,
      truncated: offset + limit < elements.length,
      elements: elements.slice(offset, offset + limit),
    };
  };
  let recentWriting: Promise<{ ids: string[] }> | undefined;
  let recentTitle: typeof recentWriting;
  let recentSurface = classroomCommands.revision;
  const trackWriting =
    (
      writeText: (args: Record<string, unknown>) => Promise<{ ids: string[] }>,
    ) =>
    async (args: Record<string, unknown>) => {
      const scope = classroomCommands.revision;
      const previous = recentSurface === scope ? recentWriting : undefined;
      const previousTitle = recentSurface === scope ? recentTitle : undefined;
      const title =
        args.role === "title" ||
        (args.replaceRecent === true && previous && previous === previousTitle);
      const write = async () => {
        if (args.replaceRecent === true && !args.id) {
          const prior = await (title ? previousTitle : previous);
          if (!prior?.ids.length || scope !== classroomCommands.revision) {
            throw new Error(t("fcboard.text_to_edit_not_found"));
          }
          return writeText({ ...args, id: prior.ids[0] });
        }
        return writeText(args);
      };
      const result = write();
      recentSurface = scope;
      recentWriting = result;
      recentTitle = title ? result : previousTitle;
      try {
        const receipt = await result;
        if (
          recentWriting === result &&
          scope === classroomCommands.revision &&
          !classroomCommands.has("document.draw")
        ) {
          const written = new Set(receipt.ids);
          revealNewContent(
            api,
            api.getSceneElements().filter((el) => written.has(el.id)),
            [],
          );
        }
        return receipt;
      } catch (failure) {
        if (recentWriting === result) {
          recentWriting = previous;
        }
        if (recentTitle === result) {
          recentTitle = previousTitle;
        }
        throw failure;
      }
    };
  const registrations = [
    registerPenAgent(api),
    classroomCommands.register("canvas.snapshot", "@internal", async (args) => {
      const signal =
        args.signal instanceof AbortSignal ? args.signal : undefined;
      signal?.throwIfAborted();
      if (classroomCommands.has("document.snapshot")) {
        const snapshot = await classroomCommands.execute({
          name: "document.snapshot",
          args: { capture: args.capture !== false, screen: args.screen },
        });
        signal?.throwIfAborted();
        return snapshot;
      }
      const ids = Array.isArray(args.sourceIds) ? args.sourceIds : [];
      const capture = args.capture !== false;
      const nativeScreen =
        capture && args.screen === true && Capacitor.isNativePlatform();
      const state = api.getAppState();
      const viewport = contentViewport(api);
      const snapshot = await boardContext(
        api,
        !ids.length,
        ids.length
          ? api.getSceneElements().filter((element) => ids.includes(element.id))
          : undefined,
        viewport,
        capture && !nativeScreen,
      );
      signal?.throwIfAborted();
      if (nativeScreen) {
        const start = sceneCoordsToViewportCoords(
          { sceneX: viewport.left, sceneY: viewport.top },
          state,
        );
        const end = sceneCoordsToViewportCoords(
          { sceneX: viewport.right, sceneY: viewport.bottom },
          state,
        );
        const region =
          start.x >= 0 &&
          start.y >= 0 &&
          end.x <= innerWidth &&
          end.y <= innerHeight
            ? captureRegion({
                left: start.x,
                top: start.y,
                right: end.x,
                bottom: end.y,
              })
            : undefined;
        const { image } = await NativeClassroom.captureFrame(
          region ? { region } : undefined,
        );
        signal?.throwIfAborted();
        const sameViewport =
          JSON.stringify(viewport) === JSON.stringify(contentViewport(api));
        return {
          ...snapshot,
          image,
          ...(region && sameViewport ? { imageViewport: viewport } : {}),
        };
      }
      return snapshot;
    }),
    registerResourceCommands(api),
    registerLanguageCommands(api),
    classroomCommands.register(
      "canvas.configure",
      "Configure the existing controls. Read canvas.inspect.configuration first. args: backgroundColor=#RRGGBB, backgroundPattern=0 (none) or 1..13; tip=fine|thick; dualPen=boolean (requires thickThreshold or device calibration); thickThreshold=1..240, brushVariation=0..50, palmEraser=boolean, palmThreshold=16..120, eraserMode=stroke|object, eraserSize=12..240; multiStroke and toolbarReversed=boolean. Sizes and thresholds use CSS pixels. Background and multiStroke apply only to the whiteboard. Returns actual committed configuration; never changes existing handwriting.",
      async ({ signal, ...input }) => {
        if (signal !== undefined && !(signal instanceof AbortSignal)) {
          throw new Error(t("fcboard.invalid_style_parameters"));
        }
        if (
          classroomCommands.has("document.configure") &&
          !Object.keys(input).some((key) => key.startsWith("toolbar"))
        ) {
          return classroomCommands.execute({
            name: "document.configure",
            args: { ...input, signal },
          });
        }
        const request = new AbortController();
        const cancel = () => request.abort();
        signal?.addEventListener("abort", cancel, { once: true });
        if (signal?.aborted) {
          cancel();
        }
        configurations.add(request);
        try {
          return await configureCanvas(
            api,
            input,
            inkProfile(),
            request.signal,
          );
        } finally {
          signal?.removeEventListener("abort", cancel);
          configurations.delete(request);
        }
      },
    ),
    classroomCommands.register(
      "canvas.inspect",
      "Inspect actual objects, selection, pen, writable viewport and zoom on the visible board/document layer. bounds=[left,top,right,bottom]; use the returned coordinates. Inspect before/after changes; never operate on a hidden board.",
      inspect,
    ),
    classroomCommands.register(
      "canvas.toolbar",
      "Show or hide the original board toolbar; boolean args.visible is required. Hiding also closes properties and menus.",
      (args) => {
        if (typeof args.visible !== "boolean") {
          throw new Error(t("fcboard.specify_whether_to_show_the_toolbar"));
        }
        api.updateScene({
          appState: { toolbarHidden: !args.visible, openMenu: null },
        });
      },
    ),
    classroomCommands.register(
      "canvas.action",
      `Perform an existing board action; args.action must be ${Array.from(
        actions,
      ).join(
        ",",
      )}, setZoom (args.zoom is a factor), or pan (args.dx/dy move the canvas in screen pixels)`,
      async (args) => {
        if (classroomCommands.has("document.draw")) {
          if (
            [
              "zoomIn",
              "zoomOut",
              "resetZoom",
              "zoomToFit",
              "zoomToFitSelection",
            ].includes(String(args.action))
          ) {
            return classroomCommands.execute({ name: "document.zoom", args });
          }
          if (
            [
              "bringForward",
              "sendBackward",
              "bringToFront",
              "sendToBack",
              "toggleElementLock",
            ].includes(String(args.action))
          ) {
            return classroomCommands.execute({ name: "document.action", args });
          }
          if (args.action === "duplicateSelection") {
            return classroomCommands.execute({
              name: "document.duplicate",
              args,
            });
          }
          if (args.action === "selectAll") {
            const document = classroomCommands.read("document") as
              | { ink?: InkStroke[] }
              | undefined;
            return classroomCommands.execute({
              name: "document.select",
              args: { ids: (document?.ink || []).map((stroke) => stroke.id) },
            });
          }
          if (args.action === "undo" || args.action === "redo") {
            return classroomCommands.execute({
              name: `document.${args.action}`,
            });
          }
          throw new Error(
            t(
              "fcboard.this_action_is_for_the_board_in_a_document_turn_pages_annotate_circle_undo_or_describe_what_to",
            ),
          );
        }
        if (args.action === "setZoom" || args.action === "pan") {
          const state = api.getAppState();
          const zoom = args.action === "setZoom" ? args.zoom : state.zoom.value;
          const dx = args.action === "pan" ? args.dx ?? 0 : 0;
          const dy = args.action === "pan" ? args.dy ?? 0 : 0;
          if (
            typeof zoom !== "number" ||
            !Number.isFinite(zoom) ||
            zoom <= 0 ||
            typeof dx !== "number" ||
            typeof dy !== "number" ||
            !Number.isFinite(dx + dy) ||
            Math.max(Math.abs(dx), Math.abs(dy)) > 1e6 ||
            (args.action === "pan" && !dx && !dy)
          ) {
            throw new Error(t("fcboard.invalid_ai_command_please_try_again"));
          }
          const center = {
            x: state.offsetLeft + state.width / 2,
            y: state.offsetTop + state.height / 2,
          };
          const view = getStateForPinch(
            center,
            { x: center.x + dx, y: center.y + dy },
            getNormalizedZoom(zoom),
            state,
          );
          api.updateScene({
            appState: { ...view, userToFollow: null },
            captureUpdate: CaptureUpdateAction.NEVER,
          });
          return view;
        }
        if (args.action === "toggleBoardPin") {
          const selection = selectedBoardElements(api);
          const ids = new Set(selection.map((item) => item.id));
          const pinned = !selection.every(isBoardPinned);
          api.updateScene({
            elements: api.getSceneElementsIncludingDeleted().map((item) =>
              ids.has(item.id)
                ? newElementWith(item, {
                    customData: { ...item.customData, fcPinned: pinned },
                  })
                : item,
            ),
            captureUpdate: CaptureUpdateAction.IMMEDIATELY,
          });
          return;
        }
        if (!actions.has(args.action as ActionName)) {
          throw new Error(t("fcboard.this_board_action_is_unavailable"));
        }
        const scoped = new Set([
          "duplicateSelection",
          "group",
          "ungroup",
          "sendBackward",
          "bringForward",
          "sendToBack",
          "bringToFront",
          "flipHorizontal",
          "flipVertical",
          "toggleElementLock",
        ]);
        const ids =
          args.ids === undefined
            ? undefined
            : commandObjectIds(args.ids, api.getSceneElements());
        if (ids && !scoped.has(String(args.action))) {
          throw new Error(t("fcboard.this_board_action_is_unavailable"));
        }
        const before = new Set(
          api.getSceneElements().map((element) => element.id),
        );
        await api.executeAction(
          args.action as ActionName,
          undefined,
          ids ? [...ids] : undefined,
          args.signal instanceof AbortSignal ? args.signal : undefined,
        );
        if (ids) {
          return {
            ids: api
              .getSceneElements()
              .filter(
                (element) => ids.has(element.id) || !before.has(element.id),
              )
              .map((element) => element.id),
          };
        }
      },
    ),
    classroomCommands.register(
      "canvas.tool",
      "Switch the current visible surface tool: args.tool=selection|lasso|freedraw|eraser|text|rectangle|ellipse|diamond|line|arrow|hand|image|frame|laser. selection/lasso use the factory circle selector. For eraser, optional args.eraserMode=stroke|object and args.eraserSize=12..240 configure the real eraser before switching.",
      async (args) => {
        if (args.eraserMode !== undefined || args.eraserSize !== undefined) {
          if (args.tool !== "eraser") {
            throw new Error(t("fcboard.invalid_style_parameters"));
          }
          await classroomCommands.execute({
            name: "canvas.configure",
            args: {
              ...(args.eraserMode !== undefined
                ? { eraserMode: args.eraserMode }
                : {}),
              ...(args.eraserSize !== undefined
                ? { eraserSize: args.eraserSize }
                : {}),
              ...(args.signal instanceof AbortSignal
                ? { signal: args.signal }
                : {}),
            },
          });
        }
        if (args.signal instanceof AbortSignal) {
          args.signal.throwIfAborted();
        }
        if (classroomCommands.has("document.tool")) {
          return classroomCommands.execute({
            name: "document.tool",
            args: {
              ...args,
              tool: args.tool === "lasso" ? "selection" : args.tool,
            },
          });
        }
        const tools = [
          "selection",
          "lasso",
          "freedraw",
          "eraser",
          "text",
          "rectangle",
          "ellipse",
          "diamond",
          "line",
          "arrow",
          "hand",
          "image",
          "frame",
          "laser",
        ] as const;
        const tool = tools.find((value) => value === args.tool);
        if (!tool) {
          throw new Error(t("fcboard.unknown_tool"));
        }
        api.setActiveTool({ type: tool === "selection" ? "lasso" : tool });
        return { tool: api.getAppState().activeTool };
      },
    ),
    classroomCommands.register("canvas.editText", "@internal", () => {
      if (classroomCommands.has("document.editText")) {
        return classroomCommands.execute({ name: "document.editText" });
      }
      const selected = selectedBoardElements(api);
      if (
        selected.length !== 1 ||
        selected[0].type !== "text" ||
        !api.editTextElement(selected[0].id)
      ) {
        throw new Error(t("fcboard.this_board_action_is_unavailable"));
      }
    }),
    classroomCommands.register(
      "canvas.style",
      "Style target=pen (future strokes only, preserving existing objects) or target=selection (selected objects only). Omit target to follow the active selection. args.color/background are hex (background also transparent); width=1..30,fontSize=8..200,fontWeight=400|700,fontFamily=1|2|3|5|6|7|8|9|10,opacity=0..100,roughness=0..2,textAlign=left|center|right,fillStyle=hachure|cross-hatch|solid|zigzag,strokeStyle=solid|dashed|dotted. pen=hard|brush|highlighter|dashed|rainbow|text|shape|magic|function|calculation|language controls future handwriting.",
      async (args) => {
        if (classroomCommands.has("document.style")) {
          return classroomCommands.execute({ name: "document.style", args });
        }
        const supported = [
          "target",
          "ids",
          "color",
          "background",
          "width",
          "fontSize",
          "fontFamily",
          "fontWeight",
          "opacity",
          "roughness",
          "textAlign",
          "fillStyle",
          "strokeStyle",
          "pen",
        ];
        if (
          !Object.keys(args).some((key) => !["target", "ids"].includes(key)) ||
          Object.keys(args).some((key) => !supported.includes(key))
        ) {
          throw new Error(t("fcboard.invalid_style_parameters"));
        }
        const scope = args.ids === undefined ? undefined : objectIds(args.ids);
        const selection = scope
          ? api.getSceneElements().filter((element) => scope.has(element.id))
          : selectedBoardElements(api);
        if (scope && (args.target === "pen" || args.pen !== undefined)) {
          throw new Error(t("fcboard.invalid_style_parameters"));
        }
        const apply = (name: ActionName, value?: unknown) =>
          api.executeAction(
            name,
            value,
            selection.map((element) => element.id),
            args.signal instanceof AbortSignal ? args.signal : undefined,
          );
        const penOnly = args.target === "pen" || args.pen !== undefined;
        if (
          (args.target !== undefined &&
            !["pen", "selection"].includes(String(args.target))) ||
          (args.target === "selection" &&
            (args.pen !== undefined || !selection.length)) ||
          (penOnly && args.fontWeight !== undefined) ||
          (!penOnly && selection.some((element) => element.locked))
        ) {
          throw new Error(t("fcboard.invalid_style_parameters"));
        }
        const pen = (
          ["hard", "brush", "highlighter", "dashed", "rainbow"] as const
        ).find((value) => value === args.pen);
        const assist = inkAssistMode(args.pen);
        if (args.pen !== undefined && !pen && !assist) {
          throw new Error(t("fcboard.unknown_pen_type"));
        }
        for (const key of ["color", "background"] as const) {
          if (
            args[key] !== undefined &&
            (typeof args[key] !== "string" ||
              (!/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(args[key] as string) &&
                !(key === "background" && args[key] === "transparent")))
          ) {
            throw new Error(t("fcboard.invalid_color"));
          }
        }
        const numeric: Record<string, [number, number, ActionName]> = {
          fontSize: [8, 200, "changeFontSize"],
          opacity: [0, 100, "changeOpacity"],
          roughness: [0, 2, "changeSloppiness"],
        };
        for (const [key, [min, max]] of Object.entries(numeric)) {
          if (
            args[key] !== undefined &&
            (typeof args[key] !== "number" ||
              !Number.isFinite(args[key]) ||
              (args[key] as number) < min ||
              (args[key] as number) > max)
          ) {
            throw new Error(t("fcboard.style_key_is_out_of_range", { key }));
          }
        }
        const choices: Record<string, [string[], ActionName]> = {
          textAlign: [["left", "center", "right"], "changeTextAlign"],
          fillStyle: [
            ["hachure", "cross-hatch", "solid", "zigzag"],
            "changeFillStyle",
          ],
          strokeStyle: [["solid", "dashed", "dotted"], "changeStrokeStyle"],
        };
        for (const [key, [values]] of Object.entries(choices)) {
          if (args[key] !== undefined && !values.includes(String(args[key]))) {
            throw new Error(t("fcboard.invalid_style_key", { key }));
          }
        }
        if (
          args.fontFamily !== undefined &&
          !Object.values(FONT_FAMILY).includes(
            args.fontFamily as typeof FONT_FAMILY.Helvetica,
          )
        ) {
          throw new Error(t("fcboard.unknown_font"));
        }
        if (
          args.fontWeight !== undefined &&
          args.fontWeight !== 400 &&
          args.fontWeight !== 700
        ) {
          throw new Error(t("fcboard.invalid_style_parameters"));
        }
        const textIds = new Set(
          (args.fontWeight !== undefined ? selection : [])
            .filter((element) => element.type === "text" && !element.locked)
            .map((element) => element.id),
        );
        if (args.fontWeight !== undefined && !textIds.size) {
          throw new Error(t("fcboard.invalid_style_parameters"));
        }
        if (
          args.width !== undefined &&
          (typeof args.width !== "number" ||
            !Number.isFinite(args.width) ||
            args.width < 1 ||
            args.width > 30)
        ) {
          throw new Error(t("fcboard.pen_width_out_of_range"));
        }
        if (penOnly || !selection.length) {
          if (pen || assist) {
            api.setActiveTool({ type: "freedraw" });
          }
          const fields = {
            color: "currentItemStrokeColor",
            background: "currentItemBackgroundColor",
            width: "currentItemStrokeWidth",
            fontSize: "currentItemFontSize",
            fontFamily: "currentItemFontFamily",
            opacity: "currentItemOpacity",
            roughness: "currentItemRoughness",
            textAlign: "currentItemTextAlign",
            fillStyle: "currentItemFillStyle",
            strokeStyle: "currentItemStrokeStyle",
          } as const;
          flushSync(() =>
            api.updateScene({
              appState: {
                ...(pen || assist
                  ? {
                      selectedElementIds: {},
                      selectedGroupIds: {},
                      whiteboardSelection: undefined,
                      ...switchWhiteboardPen(api.getAppState(), pen || "hard"),
                      currentItemInkAssist: assist,
                    }
                  : {}),
                ...(args.color !== undefined
                  ? { currentItemInkGradient: undefined }
                  : {}),
                ...Object.fromEntries(
                  Object.entries(fields)
                    .filter(([key]) => args[key] !== undefined)
                    .map(([key, field]) => [field, args[key]]),
                ),
              },
            }),
          );
          return { target: "pen" };
        }
        const target =
          scope ??
          new Set(
            Object.keys(api.getAppState().selectedElementIds).filter(
              (id) => api.getAppState().selectedElementIds[id],
            ),
          );
        let graphsOnly = false;
        if (
          (args.color !== undefined ||
            args.width !== undefined ||
            args.strokeStyle !== undefined) &&
          api
            .getSceneElements()
            .some(
              (element) =>
                element.type === "image" &&
                !element.locked &&
                target.has(element.id) &&
                element.customData?.fcPlot?.renderer === "canvas",
            )
        ) {
          const revision = classroomCommands.revision;
          const { styleFunctionPlots } = await import("./boardPlot");
          if (
            revision !== classroomCommands.revision ||
            (!scope &&
              (Object.keys(api.getAppState().selectedElementIds).filter(
                (id) => api.getAppState().selectedElementIds[id],
              ).length !== target.size ||
                Array.from(target).some(
                  (id) => !api.getAppState().selectedElementIds[id],
                )))
          ) {
            return { cancelled: true };
          }
          graphsOnly = styleFunctionPlots(
            api,
            {
              color: args.color as string | undefined,
              width: args.width as number | undefined,
              strokeStyle: args.strokeStyle as
                | "solid"
                | "dashed"
                | "dotted"
                | undefined,
            },
            target,
          );
        }
        if (args.color) {
          if (!graphsOnly) {
            await apply("changeStrokeColor", {
              currentItemStrokeColor: args.color,
            });
          }
        }
        if (args.background) {
          await apply("changeBackgroundColor", {
            currentItemBackgroundColor: args.background,
          });
        }
        if (args.width && !graphsOnly) {
          await apply("changeStrokeWidth", args.width);
        }
        for (const [key, [, , action]] of Object.entries(numeric)) {
          if (args[key] !== undefined) {
            await apply(action, args[key]);
          }
        }
        for (const [key, [, action]] of Object.entries(choices)) {
          if (
            args[key] !== undefined &&
            !(graphsOnly && key === "strokeStyle")
          ) {
            await apply(action, args[key]);
          }
        }
        if (args.fontWeight !== undefined) {
          await apply("changeFontWeight", args.fontWeight);
        }
        if (args.fontFamily !== undefined) {
          await apply("changeFontFamily", {
            currentItemFontFamily: args.fontFamily,
          });
        }
      },
    ),
    classroomCommands.register(
      "canvas.ink",
      "Insert editable ink and labels atomically. Optional drawing={name,size:[width,height],parts} composes named paths/beziers/lines/arrows/ellipses/rectangles/text in one aspect-preserving design frame; optional bounds fixes its exact scene area, otherwise finds a modest free visible area. This returns real editable pen/text IDs, not an image. Optional curves are cubic Bezier control points: each path has 1+3*n points (start, control1, control2, end, ...). closed=true closes paths. Optional labels=[{text,position:[x,y],fontSize,presentation:match|handwritten|text}] use independent editable text, fontSize in scene units; all coordinates follow coordinateSpace. One path: args.strokes=[[400,300],[430,280],[460,300]]. Multiple paths: wrap each path in an outer array. Inspect the surface first. Use coordinateSpace=scene or omit it for explicit board/document coordinates. Use viewport only for normalized 0..1000 along both visible axes, with revision when available. Optional pen=hard|brush|highlighter|dashed|rainbow, color hex, width=1..30, opacity=0..100. When adding dictated text supply args.text and args.bounds={left,top,right,bottom} in board/document coordinates. replaceIds replaces the actual source objects. Returns object ids.",
      async (args) => {
        if (args.signal instanceof AbortSignal) {
          args.signal.throwIfAborted();
        }
        if (classroomCommands.has("document.draw")) {
          return classroomCommands.execute({ name: "document.strokes", args });
        }
        const board = () =>
          (classroomCommands.read("boards") as { active?: string } | undefined)
            ?.active || api.id;
        const target = board();
        const replaced = commandObjectIds(
          args.replaceIds ?? [],
          api.getSceneElements(),
          true,
        );
        if (
          api
            .getSceneElements()
            .some((element) => replaced.has(element.id) && element.locked)
        ) {
          throw new Error(t("fcboard.selection_unlock_first"));
        }
        const signature = () =>
          JSON.stringify(
            api.getSceneElements().filter((item) => replaced.has(item.id)),
          );
        const before = signature();
        let elements = await prepareInkWriting(args, () => {
          if (
            classroomCommands.has("document.draw") ||
            board() !== target ||
            signature() !== before
          ) {
            throw new DOMException("Question target changed", "AbortError");
          }
          const state = api.getAppState();
          return {
            viewport: contentViewport(api),
            obstacles: api
              .getSceneElements()
              .filter((item) => !replaced.has(item.id))
              .map((item) => {
                const [left, top, right, bottom] = getCommonBounds([item]);
                return { left, top, right, bottom };
              }),
            scale: state.zoom.value,
            inkStyle: inkStrokeStyle(
              args,
              state,
              inkProfile(),
              state.zoom.value,
            ),
            fontFamily: state.currentItemFontFamily,
            fontSize: (state.currentItemFontSize || 24) / state.zoom.value,
            color: state.currentItemStrokeColor || "#000000",
            width: state.currentItemStrokeWidth || 2,
            opacity: state.currentItemOpacity ?? 100,
          };
        });
        if (args.signal instanceof AbortSignal) {
          args.signal.throwIfAborted();
        }
        if (
          classroomCommands.has("document.draw") ||
          board() !== target ||
          signature() !== before
        ) {
          throw new DOMException("Question target changed", "AbortError");
        }
        if (args.avoidOverlap) {
          elements = placeInkWriting(
            elements,
            contentViewport(api),
            api
              .getSceneElements()
              .filter((el) => !replaced.has(el.id))
              .map((el) => {
                const [left, top, right, bottom] = getCommonBounds([el]);
                return { left, top, right, bottom };
              }),
            api.getAppState().zoom.value,
          );
        }
        api.updateScene({
          elements: [
            ...api
              .getSceneElementsIncludingDeleted()
              .map((item) =>
                replaced.has(item.id)
                  ? newElementWith(item, { isDeleted: true })
                  : item,
              ),
            ...elements,
          ],
          ...(args.select === false
            ? {}
            : { appState: objectSelection(elements) }),
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        });
        revealNewContent(api, elements, []);
        return { ids: elements.map((element) => element.id) };
      },
    ),
    classroomCommands.register(
      "canvas.text",
      "Insert or update any editable text; args.text is required. Optional position=[x,y] sets the exact top-left without auto-layout (coordinateSpace=scene or normalized viewport 0..1000, optional revision). fontSize=8..200 in scene units overrides inherited size. args.id updates the existing text object or the complete generated handwriting group containing that stroke. Without id, insert beside the selection using its color/size. args.presentation=match|handwritten|text; placement=center finds space in the current visible canvas independently of previous selection. New role=title text centers in the visible canvas by default at 36 screen pixels; body text follows nearby handwriting. Returns the actual written object IDs, which may change when strokes are replaced.",
      trackWriting(async (args) => {
        if (args.signal instanceof AbortSignal) {
          args.signal.throwIfAborted();
        }
        if (
          typeof args.text !== "string" ||
          !args.text.trim() ||
          args.text.length > 10000
        ) {
          throw new Error(t("fcboard.text_is_empty_or_too_long"));
        }
        if (
          args.presentation !== undefined &&
          !["match", "handwritten", "text"].includes(String(args.presentation))
        ) {
          throw new Error(t("fcboard.unknown_answer_style"));
        }
        if (args.role !== undefined && args.role !== "title") {
          throw new Error(t("fcboard.invalid_style_parameters"));
        }
        const placement =
          args.placement ?? (args.role === "title" ? "center" : undefined);
        if (classroomCommands.has("document.draw")) {
          return (await classroomCommands.execute({
            name: "document.text",
            args: { ...args, placement },
          })) as { ids: string[] };
        }
        if (
          args.fontSize !== undefined &&
          (typeof args.fontSize !== "number" ||
            !Number.isFinite(args.fontSize) ||
            args.fontSize < 8 ||
            args.fontSize > 200)
        ) {
          throw new Error(t("fcboard.invalid_style_parameters"));
        }
        const position =
          args.position === undefined
            ? undefined
            : inkCoordinates(
                [[args.position as [number, number]]],
                args,
                contentViewport(api),
              )[0][0];
        if (
          position &&
          (position.length !== 2 ||
            !position.every(
              (value) => typeof value === "number" && Number.isFinite(value),
            ))
        ) {
          throw new Error(t("fcboard.invalid_annotation_coordinates"));
        }
        const existing = args.id
          ? api
              .getSceneElements()
              .find((el) => el.id === args.id && !el.isDeleted)
          : undefined;
        if (existing?.locked) {
          throw new Error(t("fcboard.selection_unlock_first"));
        }
        const presentation = args.presentation as
          | "match"
          | "handwritten"
          | "text"
          | undefined;
        if (
          existing?.type === "freedraw" &&
          existing.customData?.fcWrittenGroup
        ) {
          const group = api
            .getSceneElements()
            .filter(
              (element) =>
                !element.isDeleted &&
                element.type === "freedraw" &&
                element.customData?.fcWrittenGroup ===
                  existing.customData?.fcWrittenGroup,
            );
          if (!handwritingText(group).length) {
            throw new Error(t("fcboard.text_to_edit_not_found"));
          }
          if (group.some((element) => element.locked)) {
            throw new Error(t("fcboard.selection_unlock_first"));
          }
          if (position) {
            return (await classroomCommands.execute({
              name: "canvas.ink",
              args: {
                avoidOverlap: args.avoidOverlap,
                labels: [
                  {
                    text: args.text,
                    position,
                    fontSize:
                      args.fontSize ??
                      Math.max(
                        8,
                        Math.min(
                          200,
                          inkLineHeight(
                            group,
                            1 / api.getAppState().zoom.value,
                          ) / 1.25,
                        ),
                      ),
                    presentation:
                      presentation === "text" ? "text" : "handwritten",
                  },
                ],
                color: existing.strokeColor,
                opacity: existing.opacity,
                replaceIds: group.map((element) => element.id),
                signal: args.signal,
              },
            })) as { ids: string[] };
          }
          const ids = insertText(
            api,
            args.text,
            undefined,
            undefined,
            group,
            presentation ?? "match",
            { mode: "replace", fontSize: args.fontSize as number | undefined },
          );
          return { ids };
        }
        if (existing?.type === "text") {
          const next = convertToFcboardElements(
            [
              {
                ...existing,
                type: "text",
                text: args.text,
                originalText: args.text,
                version: existing.version + 1,
                ...(position ? { x: position[0], y: position[1] } : {}),
                ...(args.fontSize !== undefined
                  ? { fontSize: args.fontSize as number }
                  : {}),
                ...(args.presentation === "handwritten"
                  ? { fontFamily: FONT_FAMILY.Excalifont }
                  : args.presentation === "text"
                  ? { fontFamily: FONT_FAMILY.Helvetica }
                  : {}),
              },
            ],
            { regenerateIds: false },
          );
          await Fonts.loadElementsFonts(next);
          if (
            (args.signal instanceof AbortSignal && args.signal.aborted) ||
            classroomCommands.has("document.draw") ||
            api
              .getSceneElements()
              .find((element) => element.id === existing.id) !== existing
          ) {
            throw new DOMException("Text target changed", "AbortError");
          }
          api.updateScene({
            elements: api
              .getSceneElements()
              .flatMap((el) => (el.id === existing.id ? next : [el])),
            captureUpdate: CaptureUpdateAction.IMMEDIATELY,
          });
          return { ids: [existing.id] };
        }
        if (args.id) {
          throw new Error(t("fcboard.text_to_edit_not_found"));
        }
        if (position) {
          return (await classroomCommands.execute({
            name: "canvas.ink",
            args: {
              avoidOverlap: args.avoidOverlap,
              labels: [
                {
                  text: args.text,
                  position,
                  fontSize: args.fontSize,
                  presentation,
                },
              ],
              signal: args.signal,
            },
          })) as { ids: string[] };
        }
        const source =
          args.sourceIds !== undefined
            ? (() => {
                const ids = commandObjectIds(
                  args.sourceIds,
                  api.getSceneElements(),
                  true,
                );
                return api
                  .getSceneElements()
                  .filter((element) => ids.has(element.id));
              })()
            : selectedBoardElements(api);
        const ids = insertText(
          api,
          args.text,
          undefined,
          undefined,
          placement === "center" ? undefined : source,
          presentation,
          {
            fontSize:
              (args.fontSize as number | undefined) ??
              (!source.length && args.role !== "title"
                ? api.getAppState().currentItemFontSize
                : undefined),
            role: args.role as "title" | undefined,
            mode:
              placement === "center"
                ? "center"
                : placement === "inline"
                ? "inline"
                : "below",
          },
        );
        return { ids };
      }),
    ),
    classroomCommands.register(
      "image.generate",
      "Generate and insert a requested illustration in the current board or courseware. args.prompt is the complete description; optional args.transparent requests a transparent background. Use canvas.text for editable writing and canvas.ink for drawings that should remain editable. Returns the inserted image IDs.",
      async (args) => {
        if (
          typeof args.prompt !== "string" ||
          !args.prompt.trim() ||
          args.prompt.length > 10000 ||
          (args.transparent !== undefined &&
            typeof args.transparent !== "boolean")
        ) {
          throw new Error(t("fcboard.invalid_ai_command_please_try_again"));
        }
        const signal =
          args.signal instanceof AbortSignal
            ? args.signal
            : AbortSignal.timeout(90000);
        const ids = await insertGeneratedImage(
          api,
          args.prompt.trim(),
          signal,
          {
            transparent: args.transparent === true,
          },
        );
        return { ids };
      },
      {
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string" },
            transparent: { type: "boolean" },
          },
          required: ["prompt"],
          additionalProperties: false,
        },
      },
    ),
    classroomCommands.register(
      "canvas.resource",
      "Insert a self-contained interactive HTML lesson in the currently visible surface. args.resource contains id,title,html; prefer resources.generate to create it. Returns actual object ids. Code runs only in an isolated iframe and cannot call host tools.",
      async (args) => {
        if (args.signal instanceof AbortSignal) {
          args.signal.throwIfAborted();
        }
        const resource = validateInteractiveResource(args.resource);
        if (isToolWindow(resource.id)) {
          return openToolWindow(resource);
        }
        if (classroomCommands.has("document.resource")) {
          return classroomCommands.execute({
            name: "document.resource",
            args: { ...args, resource },
          });
        }
        const viewport = contentViewport(api);
        const scale = api.getAppState().zoom.value;
        const position = resourcePlacement(viewport, scale, "lesson");
        const ids = insertElements(api, [
          newIframeElement({
            type: "iframe",
            ...position,
            strokeWidth: 0,
            customData: {
              fcInteractiveResource: resource,
              generationData: { status: "done", html: resource.html },
            },
          }),
        ]);
        api.setActiveTool({ type: "lasso" });
        return { ids };
      },
    ),
    classroomCommands.register(
      "canvas.shapes",
      "Create native shapes and text at exact scene/document coordinates in args.shapes. Supports explicit styles/fonts, names, container labels and arrow start/end bindings to local IDs within the same batch. Returns actual committed element IDs. Optional replaceIds revises exactly those objects. Existing content and live selection are preserved unless select=true.",
      (args) =>
        classroomCommands.execute({
          name: "canvas.ink",
          args: {
            shapes: args.shapes,
            avoidOverlap: args.avoidOverlap,
            replaceIds: args.replaceIds,
            select: args.select === true,
            signal: args.signal,
          },
        }),
    ),
    classroomCommands.register(
      "canvas.animate",
      'Animate incremental board writing using a flat args.commands array, for example {"commands":[{"type":"write_text","id":"note","text":"board text","x":0,"y":0,"duration":0.8}]}. Internal commands use type, never nested name/args. Types include write_text/draw_path/draw_arrow with id,x,y,width,height,text,points,color,duration. Returns lessonId and real objects. Inspect lessonId/tutorId before correcting, pass args.lessonId and reuse command.id=tutorId to preserve position/size/color. Use canvas.text role=title for independent titles.',
      async (args) => {
        const signal =
          args.signal instanceof AbortSignal ? args.signal : undefined;
        signal?.throwIfAborted();
        if (
          args.lessonId !== undefined &&
          (typeof args.lessonId !== "string" ||
            !inspect().elements.some(
              (element) => element.lessonId === args.lessonId,
            ))
        ) {
          throw new DOMException(
            "Writing to revise is no longer visible",
            "AbortError",
          );
        }
        const lesson = validateLesson({
          title: t("fcboard.aiMessages.boardActions"),
          steps: [{ say: "", commands: args.commands }],
          quiz: [],
        });
        const renderer = new LessonCanvas(api, {
          id: args.lessonId as string | undefined,
          sourceIds: [],
        });
        const abort = () => renderer.cancel();
        signal?.addEventListener("abort", abort, { once: true });
        animations.add(renderer);
        try {
          await renderer.prepareStep(lesson.steps[0].commands);
          for (const command of lesson.steps[0].commands) {
            await renderer.command(
              command,
              1,
              matchMedia("(prefers-reduced-motion: reduce)").matches,
            );
          }
        } finally {
          signal?.removeEventListener("abort", abort);
          animations.delete(renderer);
        }
        if (!classroomCommands.has("document.draw")) {
          revealNewContent(
            api,
            api
              .getSceneElements()
              .filter((el) => el.customData?.fcLessonId === renderer.id),
            [],
          );
        }
        return {
          lessonId: renderer.id,
          elements: inspect().elements.filter(
            (element) => element.lessonId === renderer.id,
          ),
        };
      },
    ),
    classroomCommands.register(
      "canvas.erase",
      "Erase objects by observed args.ids, the current selection when omitted, or the area of args.region (a polygon of [x,y] points). Use coordinateSpace=scene or omit it for explicit coordinates. Use viewport only for normalized 0..1000 points and supply the observed revision when available. Regional erasure keeps outside stroke fragments and locked objects.",
      (args) => {
        if (args.signal instanceof AbortSignal) {
          args.signal.throwIfAborted();
        }
        if (classroomCommands.has("document.erase")) {
          return classroomCommands.execute({ name: "document.erase", args });
        }
        const elements = api.getSceneElementsIncludingDeleted();
        if (args.region !== undefined) {
          if (args.ids !== undefined) {
            throw new Error(t("fcboard.invalid_selection_format"));
          }
          const region = inkRegion(args, contentViewport(api));
          const next = eraseSceneRegion(
            elements,
            region.map(([x, y]) => pointFrom<GlobalPoint>(x, y)),
            [],
            0.125 / api.getAppState().zoom.value,
          );
          if (next === elements) {
            throw new Error(t("fcboard.select_an_object_first"));
          }
          erase(elements, next);
          return { changed: true };
        }
        const ids =
          args.ids === undefined
            ? selectedBoardElements(api).map((el) => el.id)
            : args.ids;
        const selected = commandObjectIds(ids, elements);
        if (elements.some((el) => selected.has(el.id) && el.locked)) {
          throw new Error(t("fcboard.selection_unlock_first"));
        }
        erase(
          elements,
          elements.map((element) =>
            selected.has(element.id)
              ? newElementWith(element, { isDeleted: true })
              : element,
          ),
        );
        return { ids: [...selected] };
      },
    ),
    classroomCommands.register(
      "canvas.clear",
      "Clear the current whiteboard only when the user explicitly requests it.",
      () =>
        classroomCommands.has("document.clearInk")
          ? classroomCommands.execute({ name: "document.clearInk" })
          : api.updateScene({
              elements: [],
              appState: {
                selectedElementIds: {},
                whiteboardSelection: undefined,
              },
              captureUpdate: CaptureUpdateAction.IMMEDIATELY,
            }),
    ),
    classroomCommands.register(
      "canvas.select",
      "Select existing objects using the ID array in args.ids.",
      async (args) => {
        if (classroomCommands.has("document.select")) {
          const result = await classroomCommands.execute({
            name: "document.select",
            args,
          });
          if (
            Array.isArray(args.ids) &&
            args.ids.length &&
            classroomCommands.has("document.tool")
          ) {
            await classroomCommands.execute({
              name: "document.tool",
              args: { tool: "selection" },
            });
          }
          return result;
        }
        const ids = commandObjectIds(args.ids, api.getSceneElements(), true);
        if (ids.size) {
          api.setActiveTool({ type: "lasso" });
        }
        api.updateScene({
          appState: {
            whiteboardSelection: undefined,
            selectedElementIds: Object.fromEntries(
              api
                .getSceneElements()
                .filter((el) => ids.has(el.id))
                .map((el) => [el.id, true]),
            ),
          },
        });
        return { ids: [...ids] };
      },
    ),
    classroomCommands.register(
      "canvas.resize",
      "Uniformly scale selected objects or args.ids, including real handwriting/text. args.scale=0.1..10; args.anchor=center (default)|top-left. Inspect real IDs and include all title strokes/groups/bound text. Preserve relative layout, pen style and editable parameters; return actual bounds.",
      (args) => {
        if (classroomCommands.has("document.resize")) {
          return classroomCommands.execute({ name: "document.resize", args });
        }
        const elements = api.getSceneElements();
        const ids = commandObjectIds(
          args.ids === undefined
            ? selectedBoardElements(api).map((element) => element.id)
            : args.ids,
          elements,
        );
        const selected = elements.filter((element) => ids.has(element.id));
        const [left, top, right, bottom] = getCommonBounds(selected);
        const anchor = resizeAnchor(args, { left, top, right, bottom });
        const next = elements.map((element) =>
          ids.has(element.id)
            ? transformBoardElement(element, anchor, args.scale as number)
            : element,
        );
        api.updateScene({
          elements: next,
          appState: { whiteboardSelection: undefined },
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        });
        return {
          ids: [...ids],
          scale: args.scale,
          bounds: getCommonBounds(
            next.filter((element) => ids.has(element.id)),
          ),
        };
      },
    ),
    classroomCommands.register(
      "canvas.align",
      "Align selected objects or args.ids as a group inside the visible canvas, preserving internal layout. args.horizontal=left|center|right; args.vertical=top|center|bottom; provide at least one. Return actual displacement/bounds.",
      (args) => {
        if (classroomCommands.has("document.align")) {
          return classroomCommands.execute({ name: "document.align", args });
        }
        const elements = api.getSceneElements();
        const ids = objectIds(
          args.ids === undefined
            ? selectedBoardElements(api).map((element) => element.id)
            : args.ids,
        );
        const [left, top, right, bottom] = getCommonBounds(
          elements.filter((element) => ids.has(element.id)),
        );
        const desired = alignmentOffset(
          args,
          { left, top, right, bottom },
          contentViewport(api),
        );
        const { dx, dy } = moveOffset(elements, ids, desired.dx, desired.dy);
        const next = elements.map((element) =>
          ids.has(element.id)
            ? transformBoardElement(element, { x: 0, y: 0 }, 1, dx, dy)
            : element,
        );
        api.updateScene({
          elements: next,
          appState: { whiteboardSelection: undefined },
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        });
        return {
          ids: [...ids],
          dx,
          dy,
          bounds: getCommonBounds(
            next.filter((element) => ids.has(element.id)),
          ),
        };
      },
    ),
    classroomCommands.register(
      "canvas.move",
      "Move the selection or args.ids by finite args.dx/dy; preserve object types and parameters.",
      (args) => {
        if (classroomCommands.has("document.move")) {
          return classroomCommands.execute({ name: "document.move", args });
        }
        if (
          typeof args.dx !== "number" ||
          typeof args.dy !== "number" ||
          !Number.isFinite(args.dx) ||
          !Number.isFinite(args.dy) ||
          Math.abs(args.dx) > 10000 ||
          Math.abs(args.dy) > 10000
        ) {
          throw new Error(t("fcboard.invalid_movement_distance"));
        }
        const elements = api.getSceneElements();
        const ids = objectIds(
          args.ids === undefined
            ? selectedBoardElements(api).map((el) => el.id)
            : args.ids,
        );
        const { dx, dy } = moveOffset(elements, ids, args.dx, args.dy);
        const next = elements.map((element) =>
          ids.has(element.id)
            ? transformBoardElement(element, { x: 0, y: 0 }, 1, dx, dy)
            : element,
        );
        api.updateScene({
          elements: next,
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        });
        return { ids: [...ids], dx, dy };
      },
    ),
    classroomCommands.context(
      "canvas.recentTitle",
      () => !!recentTitle && recentSurface === classroomCommands.revision,
    ),
    classroomCommands.context(
      "canvas.recentWriting",
      () => !!recentWriting && recentSurface === classroomCommands.revision,
    ),
    classroomCommands.context("canvas", inspect),
    classroomCommands.context("canvas.ids", () => {
      const document = classroomCommands.read("document") as
        | { ink?: InkStroke[] }
        | undefined;
      return document
        ? (document.ink ?? []).map((stroke) => stroke.id)
        : api
            .getSceneElements()
            .filter((element) => !element.isDeleted)
            .map((element) => element.id);
    }),
    classroomCommands.context("canvas.viewport", () =>
      classroomCommands.has("document.draw")
        ? (
            classroomCommands.read("document.layout") as
              | { viewport?: ContentRect }
              | undefined
          )?.viewport
        : contentViewport(api),
    ),
    classroomCommands.onInvalidate(() => {
      recentWriting = undefined;
      recentTitle = undefined;
      configurations.forEach((request) => request.abort());
      animations.forEach((animation) => animation.cancel());
      animations.clear();
    }),
  ];
  return () => {
    configurations.forEach((request) => request.abort());
    animations.forEach((animation) => animation.cancel());
    registrations.forEach((stop) => stop());
  };
};
