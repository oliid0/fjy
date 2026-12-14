import { useEffect, useRef } from "react";

import { Capacitor, registerPlugin } from "@capacitor/core";
import {
  CaptureUpdateAction,
  getCommonBounds,
  isIframeLikeElement,
} from "@fcboard/element";
import { colorToHex, MIN_FONT_SIZE } from "@fcboard/common";
import {
  switchWhiteboardPen,
  switchWhiteboardTip,
  thickContactThreshold,
  fixedRecognitionWidth,
  fourLineFence,
  whiteboardInkStyle,
} from "@fcboard/fcboard/whiteboardPen";
import { nativeInkPalettes } from "@fcboard/element/nativeInkColor";
import { rainbowInkStops } from "@fcboard/element/rainbowInk";

import type {
  AppState,
  FcboardImperativeAPI,
  UIOptions,
} from "@fcboard/fcboard/types";

import { markBoardPresented } from "./boardStartup";
import { inkAssistMode, prepareInkAssist } from "./inkRecognition";

import { classroomCommands, executeBoardCommand } from "./commands";
import { transformBoardElement } from "./canvasTransform";
import { createNativeEraserBackend } from "./nativeEraser";
import { createNativeSceneRenderer } from "./nativeScene";

import { decodeNativeInkSamples } from "./nativeInkSamples";

import "./NativeScene.scss";

type Contact = {
  owner: string;
  id: string;
  token: string;
  phase: "start" | "move" | "bounds" | "end" | "cancel";
  mode?: "pen" | "select" | "regionErase" | "erase" | "transform";
  transform?: {
    scale: number;
    dx: number;
    dy: number;
    anchorX: number;
    anchorY: number;
  };
  points: [number, number, number][];
  pointsBinary?: string;
  cutsJson?: string;
  width: number;
  height: number;
  palm?: boolean;
  pointerType: string;
  pressureSamples?: boolean;
  bounded?: boolean;
  nativeSequence?: number;
  cuts?: import("@fcboard/fcboard/eraser/stroke").NativeInkCut[];
};
const decodeContact = async (contact: Contact) => {
  await decodeNativeInkSamples(contact);
  if (contact.cutsJson) {
    contact.cuts = JSON.parse(contact.cutsJson);
    delete contact.cutsJson;
  }
  return contact;
};
type PenAppearance = {
  pen: string;
  nib?: boolean;
  pressureEnabled: boolean;
  variation: number;
  rainbow?: { colors: string[]; positions: number[] };
  gradient?: { colors: readonly string[]; size: number; x: number; y: number };
};
type OpeningPen = {
  penWidth: number;
  unit: number;
  opacity: number;
  color: string;
  dashed: boolean;
  appearance: PenAppearance;
};

const openingToken = "native-opening-page";

const ink = registerPlugin<{
  checkpoint(): Promise<void>;
  ready(options: { native: boolean; owner: string }): Promise<void>;
  configure(options: {
    owner: string;
    token: string;
    inputSpace: string;
    enabled: boolean;
    overlayPreview?: boolean;
    multiStroke: boolean;
    shortcutsEnabled: boolean;
    eraserMode: string;
    mode: "pen" | "select" | "regionErase" | "erase";
    x: number;
    y: number;
    width: number;
    height: number;
    viewportWidth: number;
    penWidth: number;
    unit: number;
    appearance: PenAppearance;
    thick?: OpeningPen;
    thickThreshold: number;
    opacity: number;
    color: string;
    dashed: boolean;
    palm: number;
    palmEnabled: boolean;
    eraserSize: number;
    blocked: number[][];
    writingFences: number[][];
    selectionBounds?: number[];
    selectionKey?: string;
    selectionMinScale?: number;
    selectionResize?: boolean;
    openingProfile?: OpeningPen & {
      supported: boolean;
      background: string;
      multiStroke: boolean;
      thick?: OpeningPen;
      thickThreshold: number;
    };
  }): Promise<void>;
  acknowledge(options: {
    owner: string;
    id: string;
    elementId?: string;
    complete?: boolean;
    writingBounds?: boolean;
  }): Promise<void>;
  remove(options: { owner: string }): Promise<void>;
  addListener(
    event: "contact",
    listener: (contact: Contact) => void,
  ): Promise<{ remove(): Promise<void> }>;
  addListener(
    event: "shortcut",
    listener: (event: { owner: string; action: string }) => void,
  ): Promise<{ remove(): Promise<void> }>;
}>("FcboardNativeInk");

// CSS stores trailing alpha; Android Color expects #AARRGGBB.
const nativeColor = (value: string) => {
  const hex = colorToHex(value);
  return hex?.length === 9
    ? `#${hex.slice(7)}${hex.slice(1, 7)}`
    : hex || value;
};

const webGestureLayers =
  ".fc-factory-shape-drawing, .fc-insertion-placement, .fc-selection-crop, .fc-recording-widget";

const boardControls = `${webGestureLayers},button,input,textarea,select,[aria-modal="true"],[role="dialog"],[role="menu"],[role="listbox"],[contenteditable="true"],.MuiPaper-root,.MuiModal-root,.fc-editor-properties,.fc-properties-popover,.fc-factory-color-wheel,.fc-combined-toolbox,.fc-resource-window,.fc-projection-window .fc-resource-window-drag,.fc-document-window-view:fullscreen,.fc-spotlight,.fc-curtain,.fc-split-board,.fc-shared-board-margin,.fc-factory-gizmos [data-gizmo],iframe,[data-native-resource-object-id]`;

const surfaceStamp = (api: FcboardImperativeAPI) => {
  const state = api.getAppState();
  return JSON.stringify([
    classroomCommands.revision,
    (classroomCommands.read("boards") as { active?: string } | undefined)
      ?.active,
    state.scrollX,
    state.scrollY,
    state.zoom.value,
    state.width,
    state.height,
    state.offsetLeft,
    state.offsetTop,
  ]);
};

/** Android owns high-frequency input and preview. Existing scene composition,
 * save/export/collaboration and history receive a single completed stroke. */
export const NativeInkInteraction = ({
  api,
  inkProfile,
  onBoardPresented,
}: {
  api: FcboardImperativeAPI;
  inkProfile?: UIOptions["inkProfile"];
  onBoardPresented?: () => void;
}) => {
  const currentProfile = useRef(inkProfile);
  const refreshProfile = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    currentProfile.current = inkProfile;
    refreshProfile.current?.();
  }, [inkProfile]);
  useEffect(() => {
    if (Capacitor.getPlatform() !== "android" || !api.nativeInk) {
      return;
    }
    let active = true;
    let failed = false;
    let frame = 0;
    let token = "";
    let configuredSurface = "";
    let configuredTool = "";
    let previous = "";
    let uiDirty = true;
    let uiViewport = "";
    let uiBounds: number[][] = [];
    let gizmoBounds: number[][] = [];
    let gizmosDirty = true;
    let uiBlocksInk = false;
    let sceneDisplay: "pending" | "native" | "web" = "pending";
    let inputConfiguration: Promise<void> | undefined;
    let startupReported = false;
    let openingContacts = Promise.resolve();
    const reportStartup = (state: AppState, usingNative: boolean) => {
      if (
        !active ||
        startupReported ||
        state.isLoading ||
        !state.width ||
        !state.height
      ) {
        return;
      }
      startupReported = true;
      void ink
        .ready({ native: usingNative, owner: api.id })
        .then(async () => {
          await openingContacts;
          if (active) {
            markBoardPresented();
            onBoardPresented?.();
            const state = api.getAppState();
            if (
              state.activeTool.type === "freedraw" &&
              state.currentItemInkAssist
            ) {
              prepareInkAssist(
                inkAssistMode(state.currentItemInkAssist),
                "board",
              );
            }
          }
        })
        .catch((error) => {
          startupReported = false;
          console.error("[startup-ready]", error);
        });
    };
    const contacts = new Map<
      string,
      { mode: NonNullable<Contact["mode"]>; token: string; surface: string }
    >();
    const eraser = createNativeEraserBackend(api.id);
    const writingFences = new Map<string, ReturnType<typeof fourLineFence>>();
    const compositionBounds = new Map<string, readonly number[]>();
    const unregisterEraser = api.registerNativeEraserBackend?.(
      eraser.erase,
      (updated, removed) => {
        eraser.synchronize(updated, removed);
        for (const id of removed) {
          compositionBounds.delete(id);
          writingFences.delete(id);
        }
        for (const element of updated) {
          const insertion = element.customData?.fcInsertion;
          if (
            !element.isDeleted &&
            element.type === "rectangle" &&
            insertion?.kind === "fourline" &&
            insertion.textIndex === 0
          ) {
            writingFences.set(element.id, fourLineFence(element));
          } else {
            writingFences.delete(element.id);
          }
          if (element.isDeleted) {
            compositionBounds.delete(element.id);
            continue;
          }
          if (element.type === "rectangle" && element.customData?.fcInsertion) {
            compositionBounds.set(element.id, getCommonBounds([element]));
          } else {
            compositionBounds.delete(element.id);
          }
        }
      },
      eraser.clip,
    );
    const selections = new Map<
      string,
      {
        ids: string[];
        versions: number[];
        region: NonNullable<
          ReturnType<typeof api.getAppState>["whiteboardSelection"]
        >;
      }
    >();
    let contactQueue = Promise.resolve();
    let queuedContacts = 0;
    let settlingLift: Contact | undefined;
    let generation = 0;
    const apply = (
      contact: Contact,
      phase = contact.phase,
      restoreSelection = true,
    ) => {
      if (phase === "bounds") {
        return api.nativeInk!({ ...contact, phase });
      }
      if (contact.mode === "transform") {
        const clear = () =>
          document.documentElement.classList.remove(
            "fc-native-selection-transform",
          );
        if (phase === "start") {
          const state = api.getAppState();
          if (state.whiteboardSelection && scene) {
            const selected = scene.selectionFor(state);
            selections.set(contact.id, {
              ids: selected.ids,
              versions: selected.elements.map((element) => element.version),
              region: state.whiteboardSelection,
            });
            document.documentElement.classList.add(
              "fc-native-selection-transform",
            );
          }
          return;
        }
        const original = selections.get(contact.id);
        selections.delete(contact.id);
        if (phase === "cancel" || !original || !contact.transform) {
          clear();
          return;
        }
        const transform = contact.transform;
        const state = api.getAppState();
        const elements = api.getSceneElements();
        const current = api.getSceneElementsMapIncludingDeleted();
        if (
          original.ids.some((id, index) => {
            const element = current.get(id);
            return (
              element?.isDeleted ||
              element?.version !== original.versions[index]
            );
          })
        ) {
          clear();
          return scene?.acknowledgeSelection(contact.id);
        }
        if (
          !Object.values(transform).every(Number.isFinite) ||
          transform.scale < 0.1 ||
          transform.scale > 10
        ) {
          throw new Error("Invalid native selection transform");
        }
        const anchor = {
          x:
            (transform.anchorX - state.offsetLeft) / state.zoom.value -
            state.scrollX,
          y:
            (transform.anchorY - state.offsetTop) / state.zoom.value -
            state.scrollY,
        };
        // Android's float round-trip can fall just below the exact font-size limit.
        const scale =
          transform.scale === 1
            ? 1
            : original.ids.reduce((value, id) => {
                const element = current.get(id);
                return element?.type === "text"
                  ? Math.max(value, MIN_FONT_SIZE / element.fontSize)
                  : value;
              }, transform.scale);
        const dx = transform.dx / state.zoom.value;
        const dy = transform.dy / state.zoom.value;
        const point = (x: number, y: number) =>
          [
            anchor.x + (x - anchor.x) * scale + dx,
            anchor.y + (y - anchor.y) * scale + dy,
          ] as const;
        const [left, top] = point(
          original.region.bounds.left,
          original.region.bounds.top,
        );
        const [right, bottom] = point(
          original.region.bounds.right,
          original.region.bounds.bottom,
        );
        const ids = new Set(original.ids);
        try {
          api.updateScene({
            elements: elements.map((element) =>
              ids.has(element.id)
                ? transformBoardElement(element, anchor, scale, dx, dy)
                : element,
            ),
            appState: {
              whiteboardSelection: {
                ...original.region,
                bounds: { left, top, right, bottom },
                path: original.region.path?.map(([x, y]) =>
                  point(x, y),
                ) as typeof original.region.path,
              },
            },
            captureUpdate: CaptureUpdateAction.IMMEDIATELY,
          });
        } catch (error) {
          clear();
          throw error;
        }
        return scene?.acknowledgeSelection(contact.id).finally(clear);
      }
      if (contact.mode === "erase") {
        return api.nativeEraserGesture!({
          ...contact,
          phase,
          restoreSelection,
        });
      }
      if (phase === "move") {
        throw new Error("Unexpected native pen movement");
      }
      if (contact.mode && contact.mode !== "pen") {
        api.nativeRegionGesture!({
          ...contact,
          mode: contact.mode,
          phase,
          restoreSelection,
        });
      } else {
        return api.nativeInk!({
          ...contact,
          phase,
          trackBounds:
            phase === "start" && !api.getSceneProjection?.()
              ? () => {
                  void ink
                    .acknowledge({
                      owner: api.id,
                      id: contact.id,
                      writingBounds: true,
                    })
                    .catch(() => {});
                }
              : undefined,
        });
      }
    };
    const fail = (error: unknown) => {
      if (!active || failed) {
        return;
      }
      failed = true;
      generation++;
      for (const [id, { mode }] of contacts) {
        apply(
          {
            id,
            mode,
            owner: api.id,
            token,
            phase: "cancel",
            points: [],
            width: 0,
            height: 0,
            pointerType: "touch",
          },
          "cancel",
        );
      }
      contacts.clear();
      scene?.dispose();
      void ink.remove({ owner: api.id }).catch(() => {});
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "NATIVE_SCENE_FIRST_FRAME_TIMEOUT"
      ) {
        console.warn("[native-whiteboard]", error);
      } else {
        api.updateScene({
          appState: {
            errorMessage:
              error instanceof Error ? error.message : String(error),
          },
        });
      }
      reportStartup(api.getAppState(), false);
    };
    // The native frame may arrive after configure resolves. Do not wait
    // for another busy WebView animation frame to acknowledge both.
    const checkStartup = () => {
      const signature = previous;
      const display = sceneDisplay;
      if (!startupReported && display !== "pending" && inputConfiguration) {
        void inputConfiguration.then(
          () => {
            if (signature === previous && !failed && sceneDisplay === display) {
              reportStartup(api.getAppState(), display === "native");
            }
          },
          () => {},
        );
      }
    };
    const scene = createNativeSceneRenderer(
      api,
      fail,
      (fallback) => {
        const display = fallback ? "web" : "native";
        if (sceneDisplay !== display) {
          sceneDisplay = display;
          checkStartup();
          schedule();
        }
      },
      true,
    );
    const sync = () => {
      frame = 0;
      const state = api.getAppState();
      if (!active || state.isLoading) {
        return;
      }
      if (failed || !scene) {
        reportStartup(state, false);
        return;
      }
      if (!state.width || !state.height) {
        return;
      }
      const inkProfile = currentProfile.current;
      const eraserSize = Math.max(
        12,
        Math.min(240, state.eraserSize ?? inkProfile?.eraserSize ?? 60),
      );
      const style = whiteboardInkStyle(
        state,
        { width: 0, height: 0, pointerType: "touch" },
        inkProfile,
        1,
      );
      const threshold = thickContactThreshold(state, inkProfile) ?? 0;
      const dual =
        !!(state.whiteboardDualPen ?? inkProfile?.dualPen) &&
        Number.isFinite(threshold) &&
        threshold > 0;
      const thickStyle = dual
        ? whiteboardInkStyle(
            state,
            { width: threshold, height: threshold, pointerType: "touch" },
            inkProfile,
            1,
          )
        : style;
      const nativeStyle = (value: typeof style) =>
        ["hard", "dashed", "highlighter", "brush", "rainbow"].includes(
          value.customData.fcInk.pen,
        );
      const appearance = (value: typeof style): PenAppearance => {
        const data = value.customData.fcInk;
        return {
          pen: data.pen,
          nib: data.nib,
          pressureEnabled:
            state.whiteboardPressure === true &&
            !fixedRecognitionWidth(data.assist),
          variation: data.variation ?? 45,
          ...(data.pen === "rainbow" && !data.gradient
            ? {
                rainbow: {
                  colors: rainbowInkStops.map((stop) => stop[1]),
                  positions: rainbowInkStops.map((stop) => stop[0]),
                },
              }
            : {}),
          ...(data.gradient
            ? {
                gradient: {
                  colors: nativeInkPalettes[data.gradient.palette],
                  size: data.gradient.size,
                  x: state.scrollX * state.zoom.value,
                  y: state.scrollY * state.zoom.value,
                },
              }
            : {}),
        };
      };
      const board = (
        classroomCommands.read("boards") as { active?: string } | undefined
      )?.active;
      const mode =
        ["selection", "lasso"].includes(state.activeTool.type) &&
        api.nativeRegionGesture
          ? "select"
          : state.activeTool.type === "eraser" &&
            state.eraserMode === "region" &&
            api.nativeRegionGesture
          ? "regionErase"
          : state.activeTool.type === "eraser" && api.nativeEraserGesture
          ? "erase"
          : "pen";
      const editingBoard =
        !state.viewModeEnabled &&
        !state.editingTextElement &&
        !document.querySelector(".fc-split-board");
      const enabled =
        editingBoard &&
        (mode !== "pen" ||
          (state.activeTool.type === "freedraw" &&
            nativeStyle(style) &&
            nativeStyle(thickStyle)));
      const overlayPreview = !!api.getSceneProjection?.();
      configuredSurface = surfaceStamp(api);
      configuredTool = state.activeTool.type;
      token = JSON.stringify([
        api.id,
        generation,
        board,
        enabled,
        overlayPreview,
        mode,
        state.scrollX,
        state.scrollY,
        state.zoom.value,
        state.currentItemPenMode,
        state.multiStroke,
        state.whiteboardPenTips,
        state.whiteboardPenWidths,
        state.whiteboardDualPen,
        threshold,
        state.currentItemInkAssist,
        state.currentItemStrokeColor,
        state.currentItemStrokeWidth,
        state.currentItemOpacity,
        state.whiteboardBrushVariation,
        state.whiteboardHardNib,
        state.whiteboardPressure,
        state.whiteboardPenTip,
        state.eraserMode,
        state.eraserSize,
        state.palmEraser,
        state.palmEraserThreshold,
        state.width,
        state.height,
        state.offsetLeft,
        state.offsetTop,
      ]);
      const viewport = JSON.stringify([
        state.offsetLeft,
        state.offsetTop,
        state.width,
        state.height,
      ]);
      if (viewport !== uiViewport) {
        uiViewport = viewport;
        uiDirty = true;
      }
      if (enabled && uiDirty) {
        uiDirty = false;
        uiBounds = [];
        gizmosDirty = true;
        uiBlocksInk = false;
        const toolbarGroups =
          ".fc-unified-toolbar :is(.fc-toolbar-leading,.fc-drawing-tools,.fc-toolbar-trailing)";
        for (const node of document.querySelectorAll<Element>(
          `${toolbarGroups},${boardControls}`,
        )) {
          if (node.matches(".fc-factory-gizmos [data-gizmo]")) {
            continue;
          }
          const box = node.getBoundingClientRect();
          if (
            box.width <= 0 ||
            box.height <= 0 ||
            box.right <= state.offsetLeft ||
            box.left >= state.offsetLeft + state.width ||
            box.bottom <= state.offsetTop ||
            box.top >= state.offsetTop + state.height
          ) {
            continue;
          }
          // Skip style resolution for controls already inside a visible group.
          // Measure overflow and portals separately, including modal backdrops.
          const modal = node.matches('[aria-modal="true"],.MuiModal-root');
          if (
            !modal &&
            uiBounds.some(
              ([left, top, right, bottom]) =>
                left <= box.left &&
                top <= box.top &&
                right >= box.right &&
                bottom >= box.bottom,
            )
          ) {
            continue;
          }
          const visibility = getComputedStyle(node);
          if (
            visibility.display === "none" ||
            visibility.visibility !== "visible" ||
            visibility.pointerEvents === "none" ||
            node.closest(".MuiModal-hidden,[hidden]")
          ) {
            continue;
          }
          uiBlocksInk ||= modal;
          uiBounds.push([box.left, box.top, box.right, box.bottom]);
        }
      }
      if (enabled && gizmosDirty) {
        gizmosDirty = false;
        gizmoBounds = [];
        for (const node of document.querySelectorAll<Element>(
          ".fc-factory-gizmos [data-gizmo]",
        )) {
          const visibility = getComputedStyle(node);
          if (
            visibility.display === "none" ||
            visibility.visibility !== "visible" ||
            visibility.pointerEvents === "none"
          ) {
            continue;
          }
          const box = node.getBoundingClientRect();
          if (box.width > 0 && box.height > 0) {
            gizmoBounds.push([box.left, box.top, box.right, box.bottom]);
          }
        }
      }
      const blocked = enabled ? [...uiBounds, ...gizmoBounds] : [];
      // Table, label and question surfaces retain their live composition path.
      // Only on-screen boxes can intercept a contact.
      if (enabled && mode === "pen") {
        for (const [left, top, right, bottom] of compositionBounds.values()) {
          const x = (left + state.scrollX) * state.zoom.value;
          const y = (top + state.scrollY) * state.zoom.value;
          const endX = (right + state.scrollX) * state.zoom.value;
          const endY = (bottom + state.scrollY) * state.zoom.value;
          if (endX > 0 && x < state.width && endY > 0 && y < state.height) {
            blocked.push([
              x + state.offsetLeft,
              y + state.offsetTop,
              endX + state.offsetLeft,
              endY + state.offsetTop,
            ]);
          }
        }
      }
      const selected = state.whiteboardSelection?.bounds;
      const members =
        mode === "select" && selected ? scene.selectionFor(state) : undefined;
      const contents = members?.elements ?? [];
      const selectionBounds =
        mode === "select" && selected
          ? [
              (selected.left + state.scrollX) * state.zoom.value +
                state.offsetLeft,
              (selected.top + state.scrollY) * state.zoom.value +
                state.offsetTop,
              (selected.right + state.scrollX) * state.zoom.value +
                state.offsetLeft,
              (selected.bottom + state.scrollY) * state.zoom.value +
                state.offsetTop,
            ]
          : undefined;
      const movesHtml = contents.some(isIframeLikeElement);
      if (movesHtml && selectionBounds) {
        const [left, top, right, bottom] = selectionBounds;
        // The live iframe and blue frame must move on the same board gesture.
        // Only this selection's handles and interior use the browser editor.
        blocked.push([left - 20, top - 20, right + 20, bottom + 20]);
      }
      const options: Parameters<typeof ink.configure>[0] = {
        owner: api.id,
        token,
        inputSpace: configuredSurface,
        overlayPreview,
        enabled:
          enabled &&
          (sceneDisplay !== "web" || overlayPreview) &&
          !uiBlocksInk &&
          blocked.length <= 512,
        multiStroke: !state.currentItemInkAssist && state.multiStroke !== false,
        shortcutsEnabled:
          !uiBlocksInk &&
          !state.editingTextElement &&
          !document.activeElement?.closest(
            'input,textarea,select,[contenteditable="true"],[role="combobox"]',
          ),
        mode,
        eraserMode: state.eraserMode || "stroke",
        x: state.offsetLeft,
        y: state.offsetTop,
        width: state.width,
        height: state.height,
        viewportWidth: innerWidth,
        penWidth: style.strokeWidth,
        unit: style.customData.fcInk.unit || 1,
        appearance: appearance(style),
        thickThreshold: dual ? threshold : 0,
        ...(dual
          ? {
              thick: {
                penWidth: thickStyle.strokeWidth,
                unit: thickStyle.customData.fcInk.unit || 1,
                opacity: thickStyle.opacity / 100,
                color: nativeColor(thickStyle.strokeColor),
                dashed: thickStyle.strokeStyle === "dashed",
                appearance: appearance(thickStyle),
              },
            }
          : {}),
        opacity: style.opacity / 100,
        color: nativeColor(style.strokeColor),
        dashed: style.strokeStyle === "dashed",
        palm: state.palmEraserThreshold ?? inkProfile?.palmThreshold ?? 36,
        palmEnabled: state.palmEraser !== false && !!api.nativeEraserGesture,
        eraserSize,
        blocked: blocked.slice(0, 512),
        writingFences: [...writingFences.values()].map(
          ([cx, cy, halfWidth, halfHeight, cos, sin]) => [
            state.offsetLeft + (cx + state.scrollX) * state.zoom.value,
            state.offsetTop + (cy + state.scrollY) * state.zoom.value,
            halfWidth * state.zoom.value,
            halfHeight * state.zoom.value,
            cos,
            sin,
          ],
        ),
        selectionBounds: movesHtml ? undefined : selectionBounds,
        selectionKey: members?.key ?? "",
        selectionMinScale: contents.reduce(
          (minimum, element) =>
            Math.max(
              minimum,
              element.type === "text" ? MIN_FONT_SIZE / element.fontSize : 0.1,
            ),
          0.1,
        ),
        selectionResize: contents.every(
          (element) => element.customData?.fcInsertion?.kind !== "table",
        ),
      };
      if (!overlayPreview) {
        options.openingProfile = {
          supported:
            // Fresh scratch boards restore the pen at origin and unit zoom,
            // even if the previous board ended on the eraser or selection.
            !state.viewModeEnabled &&
            nativeStyle(style) &&
            nativeStyle(thickStyle) &&
            !state.whiteboardBackground &&
            state.theme !== "dark" &&
            !options.appearance.gradient &&
            !options.thick?.appearance.gradient &&
            !api.getSceneProjection?.(),
          background: nativeColor(state.viewBackgroundColor || "#ffffff"),
          multiStroke: options.multiStroke,
          penWidth: options.penWidth,
          unit: options.unit,
          opacity: options.opacity,
          color: options.color,
          dashed: options.dashed,
          appearance: options.appearance,
          thick: options.thick,
          thickThreshold: options.thickThreshold,
        };
      }
      const signature = JSON.stringify(options);
      if (signature !== previous) {
        previous = signature;
        inputConfiguration = ink.configure(options);
        void inputConfiguration.catch(fail);
      }
      checkStartup();
    };
    const schedule = () => {
      if (!frame) {
        frame = requestAnimationFrame(sync);
      }
    };
    const handleContact = async (contact: Contact, received = generation) => {
      const opening = contact.token === openingToken;
      if (
        !active ||
        (failed && !opening) ||
        received !== generation ||
        contact.owner !== api.id ||
        !contact.id
      ) {
        return;
      }
      if (
        (contact.phase === "end" ||
          contact.phase === "move" ||
          contact.phase === "bounds") &&
        !contacts.has(contact.id)
      ) {
        if (contact.phase !== "bounds") {
          void ink
            .acknowledge({ owner: api.id, id: contact.id })
            .catch(() => {});
        }
        return;
      }
      const opened = contacts.get(contact.id);
      const surface =
        opened?.surface ?? (opening ? surfaceStamp(api) : configuredSurface);
      const current = () =>
        (opening || contact.token === (opened?.token ?? token)) &&
        (opening ||
          opened ||
          configuredTool === api.getAppState().activeTool.type) &&
        surface === surfaceStamp(api);
      let elementId: string | undefined;
      try {
        if (contact.phase === "cancel" || !current()) {
          await apply(contact, "cancel", surface === surfaceStamp(api));
          contacts.delete(contact.id);
        } else {
          // Register before waiting: invalidation must be able to cancel even
          // the first geometry request, not only an acknowledged contact.
          if (contact.phase === "start") {
            contacts.set(contact.id, {
              mode: contact.mode || "pen",
              token: contact.token,
              surface,
            });
          }
          const applied = apply(contact);
          const result = applied instanceof Promise ? await applied : applied;
          if (typeof result === "string") {
            elementId = result;
            if (
              contact.mode === "pen" &&
              contact.phase === "end" &&
              result === contact.id &&
              !contact.cuts?.length
            ) {
              scene?.finishedInk(result, contact.nativeSequence ?? 0);
            }
          }
          if (!active || (failed && !opening) || received !== generation) {
            return;
          }
          if (!current()) {
            apply(contact, "cancel", surface === surfaceStamp(api));
            contacts.delete(contact.id);
            return;
          }
          if (
            contact.mode === "erase" &&
            contact.phase !== "start" &&
            contact.nativeSequence
          ) {
            // Empty hits also complete vector reconciliation. Do not retain an
            // unbounded history of cuts during a long sweep over empty space.
            scene?.acknowledgeErase(contact.nativeSequence);
          }
          if (contact.phase === "end") {
            contacts.delete(contact.id);
          }
        }
      } catch (error) {
        if (!active || received !== generation) {
          return;
        }
        apply(contact, "cancel");
        fail(error);
      }
      if (contact.phase === "bounds") {
        if (contacts.has(contact.id)) {
          void ink
            .acknowledge({ owner: api.id, id: contact.id, writingBounds: true })
            .catch(() => {});
        }
      } else if (contact.mode === "erase" && contact.phase !== "end") {
        void ink.acknowledge({ owner: api.id, id: contact.id }).catch(() => {});
      } else if (contact.phase === "end") {
        const acknowledge = () => {
          if (!active || generation !== received) {
            return;
          }
          void ink
            .acknowledge({
              owner: api.id,
              id: contact.id,
              elementId,
              complete: true,
            })
            .catch(() => {});
        };
        if (elementId && scene && !api.getSceneProjection?.()) {
          // Native holds the preview until this exact canonical object is installed.
          acknowledge();
        } else {
          requestAnimationFrame(() => requestAnimationFrame(acknowledge));
        }
      }
    };
    const projectionTaps = new Map<string, Contact["points"][number]>();
    const projectionTap = (contact: Contact) => {
      if (contact.owner === api.id) {
        if (
          contact.phase === "start" &&
          !contact.palm &&
          contact.mode !== "transform" &&
          contact.points[0] &&
          api.getSceneProjection?.()
        ) {
          projectionTaps.set(contact.id, contact.points[0]);
        }
        const first = projectionTaps.get(contact.id);
        if (
          first &&
          (contact.phase === "cancel" ||
            contact.points.some(
              ([x, y]) => Math.hypot(x - first[0], y - first[1]) > 10,
            ))
        ) {
          projectionTaps.delete(contact.id);
        } else if (first && contact.phase === "end") {
          projectionTaps.delete(contact.id);
          window.dispatchEvent(
            new CustomEvent("fcboard:projection-tap", {
              detail: { owner: api.id, clientX: first[0], clientY: first[1] },
            }),
          );
        }
      }
    };
    const deliverContact = async (contact: Contact, received: number) => {
      projectionTap(contact);
      const lifted =
        contact.mode === "erase" &&
        contact.phase === "end" &&
        contact.nativeSequence;
      if (lifted) {
        settlingLift = contact;
      }
      try {
        await handleContact(contact, received);
      } finally {
        if (settlingLift === contact) {
          settlingLift = undefined;
        }
      }
    };
    const listener = ink.addListener("contact", (contact) => {
      // A crossed pen must settle between the surrounding eraser batches.
      // Unaffected writers and selection retain their synchronous entry path.
      const opening = contact.token === openingToken;
      // A completed stroke eraser can take seconds to reconcile. Its index
      // is frozen after submission. Start the next writer with the pen active
      // at contact time, even if the user switches assists before the eraser replies.
      if (
        !opening &&
        queuedContacts === 1 &&
        settlingLift &&
        eraser.submitted() &&
        contact.mode === "pen" &&
        !contact.cuts?.length &&
        !contact.cutsJson &&
        (contact.nativeSequence ?? 0) >= settlingLift.nativeSequence!
      ) {
        if (contact.pointsBinary) {
          const received = generation;
          const writer = decodeContact(contact)
            .then((decoded) => {
              if (active && received === generation) {
                return deliverContact(decoded, received);
              }
            })
            .catch(fail);
          // The next eraser must see both the new stroke and the old cuts.
          contactQueue = Promise.all([contactQueue, writer]).then(() => {});
        } else {
          void deliverContact(contact, generation).catch(fail);
        }
        return;
      }
      if (
        opening ||
        contact.mode === "erase" ||
        queuedContacts > 0 ||
        contact.pointsBinary ||
        contact.cutsJson ||
        (contact.phase === "end" && contact.cuts?.length)
      ) {
        const received = generation;
        queuedContacts++;
        contactQueue = contactQueue
          .then(async () => {
            if (active && received === generation) {
              const decoded = await decodeContact(contact);
              if (active && received === generation) {
                await deliverContact(decoded, received);
              }
            }
          })
          .catch(fail)
          .finally(() => {
            queuedContacts--;
          });
        if (opening) {
          openingContacts = contactQueue;
        }
      } else {
        void deliverContact(contact, generation).catch(fail);
      }
    });
    let shortcutQueue = Promise.resolve();
    let previousRedStyle:
      | Pick<
          AppState,
          | "currentItemStrokeColor"
          | "currentItemInkGradient"
          | "currentItemInkAssist"
        >
      | undefined;
    const shortcutListener = ink.addListener("shortcut", (event) => {
      if (!event.action || event.owner !== api.id) {
        return;
      }
      shortcutQueue = shortcutQueue
        .then(async () => {
          if (!active || failed) {
            return;
          }
          const colors: Record<string, string> = {
            red: "#ff0000",
            blue: "#0000ff",
            green: "#00ff00",
            black: "#000000",
            white: "#ffffff",
          };
          const xbhColors: Record<string, string> = {
            xbhBlue: "#3b52c8",
            xbhRed: "#ff0000",
            xbhBlack: "#000000",
            xbhMarker: "#eecf00",
          };
          if (xbhColors[event.action]) {
            const state = api.getAppState();
            previousRedStyle = undefined;
            api.updateScene({
              appState: {
                ...switchWhiteboardPen(
                  state,
                  event.action === "xbhMarker" ? "highlighter" : "hard",
                ),
                currentItemStrokeColor: xbhColors[event.action],
                currentItemInkGradient: undefined,
                currentItemInkAssist: undefined,
              },
            });
            api.setActiveTool({ type: "freedraw" });
          } else if (
            event.action === "shapePen" ||
            event.action === "textPen"
          ) {
            await classroomCommands.execute({
              name: "canvas.inkAssist",
              args: { mode: event.action === "shapePen" ? "shape" : "text" },
            });
          } else if (event.action === "undo") {
            await classroomCommands.execute({
              name: "canvas.action",
              args: { action: "undo" },
            });
          } else if (event.action === "image") {
            api.setActiveTool({ type: "image" });
          } else if (
            event.action === "penMenu" ||
            event.action === "eraserMenu"
          ) {
            const pen = event.action === "penMenu";
            const root = document.querySelector(
              `.fcboard[data-fcboard-id="${api.id}"]`,
            );
            if (
              !root?.querySelector(
                pen ? ".fc-pen-properties" : ".fc-eraser-settings",
              )
            ) {
              root
                ?.querySelector<HTMLButtonElement>(
                  pen ? "[data-toolbar-pen]" : "[data-toolbar-eraser]",
                )
                ?.click();
            }
          } else if (event.action === "red") {
            const state = api.getAppState();
            const restore =
              previousRedStyle &&
              state.currentItemStrokeColor === colors.red &&
              !state.currentItemInkGradient &&
              !state.currentItemInkAssist;
            if (restore) {
              api.updateScene({ appState: previousRedStyle });
              previousRedStyle = undefined;
            } else {
              previousRedStyle = {
                currentItemStrokeColor: state.currentItemStrokeColor,
                currentItemInkGradient: state.currentItemInkGradient,
                currentItemInkAssist: state.currentItemInkAssist,
              };
              api.updateScene({
                appState: {
                  currentItemStrokeColor: colors.red,
                  currentItemInkGradient: undefined,
                  currentItemInkAssist: undefined,
                },
              });
            }
            api.setActiveTool({ type: "freedraw" });
          } else if (colors[event.action]) {
            previousRedStyle = undefined;
            api.updateScene({
              appState: {
                currentItemStrokeColor: colors[event.action],
                currentItemInkGradient: undefined,
                currentItemInkAssist: undefined,
              },
            });
            api.setActiveTool({ type: "freedraw" });
          } else if (event.action === "tip") {
            api.updateScene({
              appState: switchWhiteboardTip(
                api.getAppState(),
                api.getAppState().whiteboardPenTip === "fine"
                  ? "thick"
                  : "fine",
              ),
            });
            api.setActiveTool({ type: "freedraw" });
          } else if (event.action === "next" || event.action === "previous") {
            await classroomCommands.execute({
              name: "board.keyPage",
              args: { direction: event.action },
            });
          } else if (event.action === "signal") {
            await executeBoardCommand({
              name: "insert.open",
              args: { kind: "signal" },
            });
          } else {
            const name = (
              {
                new: "board.new",
                save: "board.saveFile",
                share: "board.share",
                clear: "canvas.clear",
                split: "tools.split",
              } as Record<string, string>
            )[event.action];
            if (name) {
              await executeBoardCommand({
                name,
                ...(event.action === "split"
                  ? {
                      args: {
                        open: !document.querySelector(".fc-split-board"),
                        count: 2,
                      },
                    }
                  : {}),
              });
            }
          }
        })
        .catch((error) => {
          if (active) {
            api.updateScene({ appState: { errorMessage: String(error) } });
          }
        });
    });
    const scheduleUi = () => {
      uiDirty = true;
      schedule();
    };
    const observer = new MutationObserver((records) => {
      let geometryChanged = false;
      if (
        records.some((record) => {
          const target =
            record.type === "characterData"
              ? record.target.parentElement
              : record.target;
          if (record.type === "characterData") {
            return !!(
              target instanceof Element && target.closest(".fc-unified-toolbar")
            );
          }
          // The spotlight itself covers the entire viewport. Moving its
          // lens or zooming never changes the area reserved for WebView.
          if (
            target instanceof Element &&
            target.closest(".fc-spotlight") &&
            !target.matches(".fc-spotlight")
          ) {
            return false;
          }
          // Inner orb frames animate CSS variables, not the button's hit area.
          // Scanning all controls here on every frame stalls geometry gestures.
          if (
            target instanceof Element &&
            target.closest(".fc-voice-orb") &&
            !target.matches(".fc-voice-orb")
          ) {
            return false;
          }
          if (
            target instanceof SVGElement &&
            !target.matches(webGestureLayers)
          ) {
            geometryChanged ||=
              record.type === "childList" &&
              [...record.addedNodes, ...record.removedNodes].some(
                (node) =>
                  node instanceof SVGElement &&
                  (node.matches("[data-gizmo]") ||
                    !!node.querySelector("[data-gizmo]")),
              );
            geometryChanged ||=
              !!target.closest(".fc-factory-gizmos [data-gizmo]") &&
              (!target.closest("[data-gizmo-active]") ||
                record.attributeName === "data-gizmo-active");
            return false;
          }
          if (target instanceof HTMLCanvasElement) {
            return false;
          }
          if (record.type === "attributes") {
            return (
              target instanceof Element &&
              (!!target.closest(boardControls) ||
                !!target.querySelector(boardControls))
            );
          }
          return (
            (target instanceof Element && !!target.closest(boardControls)) ||
            [...record.addedNodes, ...record.removedNodes].some(
              (node) =>
                node instanceof Element &&
                (node.matches(boardControls) ||
                  !!node.querySelector(boardControls)),
            )
          );
        })
      ) {
        scheduleUi();
      } else if (geometryChanged) {
        gizmosDirty = true;
        schedule();
      }
    });
    observer.observe(document.documentElement, {
      attributeFilter: [
        "style",
        "class",
        "hidden",
        "open",
        "aria-hidden",
        "aria-modal",
        "aria-expanded",
        "aria-label",
        "disabled",
        "transform",
        "data-gizmo-active",
      ],
      childList: true,
      characterData: true,
      subtree: true,
    });
    const stops = [
      api.onChange(schedule),
      classroomCommands.register("board.settleInk", "@internal", async () => {
        if (!failed) {
          await ink.checkpoint();
          await contactQueue;
        }
      }),
      classroomCommands.watch("document", schedule),
      classroomCommands.watch("boards", schedule),
      classroomCommands.onInvalidate(() => {
        generation++;
        contactQueue = Promise.resolve();
        settlingLift = undefined;
        token = "";
        previous = "";
        inputConfiguration = undefined;
        for (const [id, { mode }] of contacts) {
          apply(
            {
              id,
              mode,
              owner: api.id,
              token,
              phase: "cancel",
              points: [],
              width: 0,
              height: 0,
              pointerType: "touch",
            },
            "cancel",
            false,
          );
        }
        contacts.clear();
        void eraser.reset().catch(fail);
        const revision = generation;
        queueMicrotask(() => {
          if (active && revision === generation) {
            eraser.synchronize(api.getSceneElements(), []);
          }
        });
        scene?.reset();
        void ink.remove({ owner: api.id }).catch(() => {});
        schedule();
      }),
    ];
    refreshProfile.current = schedule;
    addEventListener("resize", scheduleUi);
    addEventListener("scroll", scheduleUi, true);
    addEventListener("focusin", scheduleUi);
    addEventListener("focusout", scheduleUi);
    schedule();
    return () => {
      active = false;
      refreshProfile.current = undefined;
      generation++;
      document.documentElement.classList.remove(
        "fc-native-selection-transform",
      );
      cancelAnimationFrame(frame);
      observer.disconnect();
      stops.forEach((stop) => stop());
      removeEventListener("resize", scheduleUi);
      removeEventListener("scroll", scheduleUi, true);
      removeEventListener("focusin", scheduleUi);
      removeEventListener("focusout", scheduleUi);
      for (const [id, { mode }] of contacts) {
        apply(
          {
            id,
            mode,
            owner: api.id,
            token,
            phase: "cancel",
            points: [],
            width: 0,
            height: 0,
            pointerType: "touch",
          },
          "cancel",
          false,
        );
      }
      unregisterEraser?.();
      scene?.dispose();
      void eraser.reset().catch(() => {});
      void listener.then((handle) => handle.remove()).catch(() => {});
      void shortcutListener.then((handle) => handle.remove()).catch(() => {});
      void ink.remove({ owner: api.id }).catch(() => {});
    };
  }, [api, onBoardPresented]);
  return null;
};
