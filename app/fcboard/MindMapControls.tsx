import { useCallback, useEffect, useRef, useState } from "react";
import ButtonBase from "@mui/material/ButtonBase";
import { CaptureUpdateAction } from "@fcboard/fcboard";
import { getLanguage, t, useI18n } from "@fcboard/fcboard/i18n";
import { isPalmContact } from "@fcboard/fcboard/eraser/stroke";

import type { FcboardImperativeAPI, UIOptions } from "@fcboard/fcboard/types";

import { classroomCommands } from "./commands";
import { forwardEraseContact } from "./canvasContact";
import { changeMindMapNode } from "./mindMap";
import { readInsertions, renderInsertion, mindMapNodes } from "./insertObjects";
import {
  boardWritingParts,
  documentWritingParts,
  insertionWritingTargets,
  insertionWritingAt,
} from "./insertionWriting";
import { createNarrator } from "./narration";
import {
  customNarrationConfig,
  synthesizeCustomNarration,
} from "./customNarration";
import { boardInk } from "./digitalInk";
import { recognizeHandwriting } from "./ocr";
import { handwritingImage } from "./handwritingImage";
import { currentSettings, SETTINGS_CHANGED } from "./settings";
import {
  selectedNarrationEngine,
  systemSpeechEngines,
} from "./nativeNarration";
import { TransientMessage } from "./TransientMessage";
import deleteIcon from "./mindmap-assets/g_delete_note.svg?url";
import moveIcon from "./mindmap-assets/note_move.svg?url";
import addIcon from "./mindmap-assets/note_add.svg?url";
import clearIcon from "./mindmap-assets/note_clear_text.svg?url";

import type { InsertObject } from "./insertObjects";
import type { InkStroke } from "./documents";

type DocumentSurface = {
  id?: string;
  name: string;
  page: number;
  ink: InkStroke[];
  selection?: string[];
  tool?: string;
  viewport: { left: number; top: number; width: number; scroll: number };
};
type SelectedNode = { id: string; index: number; surface: string };
type NodeView = SelectedNode & {
  left: number;
  top: number;
  width: number;
  height: number;
  scale: number;
  angle: number;
  canAdd: boolean;
};
type Drag = {
  selected: SelectedNode;
  original: InsertObject;
  latest: InsertObject;
  before?: InkStroke[];
  pointerId: number;
  x: number;
  y: number;
  node: { x: number; y: number };
  scale: number;
  moved: boolean;
};

/** First contact selects a node; subsequent ordinary pen contacts enter its handwriting surface. */
export const MindMapControls = ({
  api,
  inkProfile,
}: {
  api: FcboardImperativeAPI;
  inkProfile?: UIOptions["inkProfile"];
}) => {
  useI18n();
  const [narrator] = useState(createNarrator);
  const [readService, setReadService] = useState<
    { engine: string } | { custom: ReturnType<typeof customNarrationConfig> }
  >();
  const reading = useRef<AbortController | undefined>(undefined);
  const readingSurface = useRef<string | undefined>(undefined);
  const [readingId, setReadingId] = useState<string>();
  const [papers, setPapers] = useState<
    {
      key: string;
      id: string;
      text: string;
      hasInk: boolean;
      x: number;
      y: number;
      width: number;
      height: number;
      left: number;
      top: number;
    }[]
  >([]);
  const [view, setView] = useState<NodeView>();
  const [error, setError] = useState("");
  const selected = useRef<SelectedNode | undefined>(undefined);
  const drag = useRef<Drag | undefined>(undefined);
  const refreshRef = useRef(() => {});
  const surface = useCallback(() => {
    const document = classroomCommands.read("document") as
      | DocumentSurface
      | undefined;
    const board = classroomCommands.read("boards") as
      | { active?: string }
      | undefined;
    return {
      document,
      key: document
        ? `document:${document.id || document.name}:${document.page}`
        : `board:${api.id}:${board?.active || ""}`,
    };
  }, [api]);
  const fail = useCallback(
    (failure: unknown) =>
      setError(failure instanceof Error ? failure.message : String(failure)),
    [],
  );
  const cancelDrag = useCallback(async () => {
    const current = drag.current;
    drag.current = undefined;
    if (
      current?.moved &&
      surface().key === current.selected.surface &&
      readInsertions(api).some((object) => object.id === current.original.id)
    ) {
      await renderInsertion(api, current.original, false, {
        preview: true,
        select: false,
      });
    }
  }, [api, surface]);
  useEffect(() => {
    let disposed = false;
    const writing = new Map<
      string,
      ReturnType<typeof api.getSceneElements>[number]
    >();
    const stopScene = api.onSceneMutation?.((updates, removed) => {
      for (const id of removed) {
        writing.delete(id);
      }
      for (const element of updates) {
        const kind = element.customData?.fcInsertion?.kind;
        if (!element.isDeleted && (kind === "fourline" || kind === "mindmap")) {
          writing.set(element.id, element);
        } else {
          writing.delete(element.id);
        }
      }
    });
    const refresh = () => {
      const choice = selected.current;
      const current = surface();
      if (reading.current && readingSurface.current !== current.key) {
        reading.current.abort();
        reading.current = undefined;
        narrator.stop();
        setReadingId(undefined);
      }
      const state = api.getAppState();
      const doc = current.document;
      const scene = stopScene ? [...writing.values()] : api.getSceneElements();
      const gridParts = doc
        ? documentWritingParts(
            (doc.ink || []).filter(
              (stroke) => stroke.insertion?.kind === "fourline",
            ),
          )
        : boardWritingParts(
            scene.filter(
              (item) => item.customData?.fcInsertion?.kind === "fourline",
            ),
          );
      const grids = state.toolbarHidden
        ? []
        : insertionWritingTargets(gridParts).map((grid) => {
            const zoom = doc ? doc.viewport.width / 1000 : state.zoom.value;
            const id = grid.insertion.id;
            const cx = grid.x + grid.width / 2;
            const cy = grid.y + grid.height / 2;
            const x =
              cx +
              (grid.width * Math.cos(grid.angle) +
                grid.height * Math.sin(grid.angle)) /
                2;
            const y =
              cy +
              (grid.width * Math.sin(grid.angle) -
                grid.height * Math.cos(grid.angle)) /
                2;
            return {
              key: current.key,
              id,
              text: grid.text || "",
              x: grid.x,
              y: grid.y,
              width: grid.width,
              height: grid.height,
              hasInk: grid.hasInk,
              left: doc
                ? doc.viewport.left + x * zoom
                : (x + state.scrollX) * zoom + (state.offsetLeft || 0),
              top: doc
                ? doc.viewport.top + (y - doc.viewport.scroll) * zoom
                : (y + state.scrollY) * zoom + (state.offsetTop || 0),
            };
          });
      setPapers((previous) =>
        JSON.stringify(previous) === JSON.stringify(grids) ? previous : grids,
      );
      if (
        !choice ||
        choice.surface !== current.key ||
        state.toolbarHidden ||
        !["freedraw", "lasso", "selection"].includes(
          current.document?.tool || state.activeTool.type,
        )
      ) {
        if (choice?.surface === current.key) {
          void cancelDrag().catch(fail);
        } else {
          drag.current = undefined;
        }
        selected.current = undefined;
        setView(undefined);
        return;
      }
      const parts = current.document
        ? documentWritingParts(
            current.document.ink.filter(
              (stroke) => stroke.insertion?.id === choice.id,
            ),
          )
        : boardWritingParts(
            scene.filter(
              (element) => element.customData?.fcInsertion?.id === choice.id,
            ),
          );
      const target =
        choice?.surface === current.key && !state.toolbarHidden
          ? insertionWritingTargets(parts).find(
              (item) =>
                item.insertion.kind === "mindmap" &&
                item.insertion.id === choice.id &&
                item.index === choice.index,
            )
          : undefined;
      if (!target || !choice) {
        drag.current = undefined;
        selected.current = undefined;
        setView(undefined);
        return;
      }
      const viewport = current.document?.viewport;
      const scale = viewport ? viewport.width / 1000 : state.zoom.value;
      const next = {
        ...choice,
        left: viewport
          ? viewport.left + target.x * scale
          : (target.x + state.scrollX) * scale + (state.offsetLeft || 0),
        top: viewport
          ? viewport.top + (target.y - viewport.scroll) * scale
          : (target.y + state.scrollY) * scale + (state.offsetTop || 0),
        width: target.width * scale,
        height: target.height * scale,
        scale,
        angle: target.angle,
        canAdd: target.insertion.outline.split("\n").length < 40,
      };
      setView((previous) =>
        JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
      );
    };
    refreshRef.current = refresh;
    refresh();
    const down = (event: PointerEvent) => {
      const element =
        event.target instanceof Element ? event.target : undefined;
      if (!element || element.closest("[data-mindmap-controls]")) {
        return;
      }
      if (drag.current) {
        void cancelDrag().catch(fail);
      }
      const current = surface();
      const canvas = element.closest(
        current.document ? ".fc-document-ink" : "canvas.interactive",
      );
      if (!canvas || event.button !== 0 || event.isPrimary === false) {
        return;
      }
      const state = api.getAppState();
      const tool = current.document?.tool || state.activeTool.type;
      if (
        (event.pointerType === "pen" && !!(event.buttons & 34)) ||
        (state.palmEraser !== false &&
          isPalmContact(
            event,
            state.palmEraserThreshold ?? inkProfile?.palmThreshold ?? 36,
          ))
      ) {
        return;
      }
      if (!["freedraw", "lasso", "selection"].includes(tool)) {
        selected.current = undefined;
        refresh();
        return;
      }
      if (
        ["selection", "lasso"].includes(tool) &&
        (current.document
          ? current.document.selection?.length
          : state.whiteboardSelection?.elementIds.length)
      ) {
        // SelectCacheLayer owns the next move/corner gesture after a lasso.
        // Node controls must not consume that contact or clear its selection.
        selected.current = undefined;
        refresh();
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const point = current.document
        ? [
            ((event.clientX - rect.left) * 1000) / rect.width,
            ((event.clientY - rect.top) * 1000) / rect.width +
              current.document.viewport.scroll,
          ]
        : [
            (event.clientX - (state.offsetLeft || 0)) / state.zoom.value -
              state.scrollX,
            (event.clientY - (state.offsetTop || 0)) / state.zoom.value -
              state.scrollY,
          ];
      const parts = current.document
        ? documentWritingParts(current.document.ink)
        : boardWritingParts(api.getSceneElements());
      const target = insertionWritingAt(
        insertionWritingTargets(parts).filter(
          (item) => item.insertion.kind === "mindmap",
        ),
        point,
      );
      if (!target) {
        selected.current = undefined;
        refresh();
        return;
      }
      const same =
        selected.current?.id === target.insertion.id &&
        selected.current.index === target.index &&
        selected.current.surface === current.key;
      selected.current = {
        id: target.insertion.id,
        index: target.index,
        surface: current.key,
      };
      if (!same || tool !== "freedraw") {
        if (tool !== "freedraw") {
          event.preventDefault();
          event.stopPropagation();
        }
        if (current.document) {
          void classroomCommands
            .execute({ name: "document.select", args: { ids: [] } })
            .catch(fail);
        } else {
          api.updateScene({
            appState: {
              selectedElementIds: {},
              selectedGroupIds: {},
              whiteboardSelection: undefined,
            },
          });
        }
      }
      refresh();
    };
    const move = (event: PointerEvent) => {
      const current = drag.current;
      if (!current || event.pointerId !== current.pointerId) {
        return;
      }
      if (surface().key !== current.selected.surface) {
        drag.current = undefined;
        selected.current = undefined;
        refresh();
        return;
      }
      event.preventDefault();
      const dx = (event.clientX - current.x) / current.scale;
      const dy = (event.clientY - current.y) / current.scale;
      if (!dx && !dy) {
        return;
      }
      current.moved = true;
      const object = readInsertions(api).find(
        (item) => item.id === current.original.id,
      );
      if (
        !object ||
        object.outline.split("\n").length !==
          current.original.outline.split("\n").length
      ) {
        drag.current = undefined;
        selected.current = undefined;
        refresh();
        return;
      }
      current.latest = changeMindMapNode(
        object,
        current.selected.index,
        "move",
        { x: current.node.x + dx, y: current.node.y + dy },
      )!;
      void renderInsertion(api, current.latest, false, {
        preview: true,
        select: false,
      }).catch(fail);
    };
    const up = (event: PointerEvent) => {
      const current = drag.current;
      if (!current || event.pointerId !== current.pointerId) {
        return;
      }
      move(event);
      drag.current = undefined;
      if (current.moved && surface().key === current.selected.surface) {
        void renderInsertion(api, current.latest, true, {
          before: current.before,
          select: false,
        }).catch(fail);
      }
    };
    const cancel = () => {
      void cancelDrag().catch(fail);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        cancel();
        selected.current = undefined;
        refresh();
      }
    };
    const stop = api.onChange(refresh);
    // FilePreview replaces its context during the same React commit. Observe
    // the settled page rather than mistaking that short gap for a closed file.
    const stopDocument = classroomCommands.watch("document", () =>
      queueMicrotask(() => {
        if (!disposed) {
          refresh();
        }
      }),
    );
    const stopBoards = classroomCommands.watch("boards", refresh);
    const stopInvalidation = classroomCommands.onInvalidate(() => {
      cancel();
      selected.current = undefined;
      refresh();
    });
    const dismiss = classroomCommands.register(
      "mindmap.dismiss",
      "@internal",
      async () => {
        await cancelDrag();
        selected.current = undefined;
        refresh();
      },
    );
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("resize", cancel);
    window.addEventListener("keydown", key);
    return () => {
      disposed = true;
      reading.current?.abort();
      narrator.stop();
      void cancelDrag().catch(() => {});
      stopScene?.();
      stop();
      stopDocument();
      stopBoards();
      stopInvalidation();
      dismiss();
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("resize", cancel);
      window.removeEventListener("keydown", key);
    };
  }, [api, surface, cancelDrag, fail, inkProfile, narrator]);
  const act = async (action: "add" | "clear" | "delete") => {
    const choice = selected.current;
    if (!choice || surface().key !== choice.surface) {
      return;
    }
    const object = readInsertions(api).find((item) => item.id === choice.id);
    if (!object) {
      return;
    }
    const next = changeMindMapNode(object, choice.index, action);
    if (!next) {
      const document = surface().document;
      if (document) {
        await classroomCommands.execute({
          name: "document.erase",
          args: {
            ids: document.ink
              .filter((stroke) => stroke.insertion?.id === object.id)
              .map((stroke) => stroke.id),
          },
        });
      } else {
        api.updateScene({
          elements: api
            .getSceneElements()
            .filter(
              (element) => element.customData?.fcInsertion?.id !== object.id,
            ),
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        });
      }
    } else {
      const removeIds =
        action === "clear"
          ? surface().document
            ? surface()
                .document!.ink.filter(
                  (stroke) =>
                    stroke.insertion?.id === object.id &&
                    stroke.insertion.inkCell === choice.index,
                )
                .map((stroke) => stroke.id)
            : api
                .getSceneElements()
                .filter(
                  (element) =>
                    element.customData?.fcInsertion?.id === object.id &&
                    element.customData.fcInsertion.inkCell === choice.index,
                )
                .map((element) => element.id)
          : undefined;
      await renderInsertion(api, next, true, { select: false, removeIds });
    }
    if (action === "delete") {
      selected.current = undefined;
    }
    refreshRef.current();
  };
  useEffect(() => {
    let generation = 0;
    let preference: string | undefined;
    const refresh = () => {
      const current = ++generation;
      const settings = currentSettings();
      const custom = settings.narrationProvider === "custom";
      const next = settings.narrationEnabled
        ? JSON.stringify(
            custom
              ? [
                  "custom",
                  settings.narrationEndpoint,
                  settings.narrationModel,
                  settings.narrationVoice,
                  settings.narrationKey,
                ]
              : ["system", settings.narrationEngine],
          )
        : undefined;
      if (preference !== next) {
        reading.current?.abort();
        narrator.stop();
        setReadService(undefined);
        preference = next;
      }
      if (!settings.narrationEnabled) {
        return;
      }
      if (custom) {
        try {
          setReadService({ custom: customNarrationConfig(settings) });
        } catch {
          setReadService(undefined);
        }
        return;
      }
      void systemSpeechEngines()
        .catch(() => [])
        .then((engines) => {
          if (generation === current) {
            const engine = selectedNarrationEngine(
              engines,
              settings.narrationEngine,
            );
            setReadService(engine ? { engine } : undefined);
          }
        });
    };
    refresh();
    window.addEventListener(SETTINGS_CHANGED, refresh);
    window.speechSynthesis?.addEventListener?.("voiceschanged", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      generation++;
      window.removeEventListener(SETTINGS_CHANGED, refresh);
      window.speechSynthesis?.removeEventListener?.("voiceschanged", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [narrator]);

  const readPaper = async (paper: typeof papers[number]) => {
    if (!readService) {
      return;
    }
    reading.current?.abort();
    narrator.stop();
    const request = new AbortController();
    reading.current = request;
    readingSurface.current = paper.key;
    setReadingId(paper.id);
    setError("");
    const doc = surface().document;
    const strokes =
      doc?.ink.filter(
        (stroke) =>
          stroke.insertion?.id === paper.id &&
          stroke.insertion.inkCell !== undefined,
      ) || [];
    const elements = api
      .getSceneElements()
      .filter(
        (item) =>
          item.type === "freedraw" &&
          item.customData?.fcInsertion?.id === paper.id,
      );
    const points = doc
      ? strokes.map((stroke) => stroke.points)
      : boardInk(elements);
    const configuredLanguage = currentSettings().inkLanguage;
    const language =
      configuredLanguage === "auto" ? undefined : configuredLanguage;
    try {
      const handwriting = points.length
        ? await recognizeHandwriting(
            async () => handwritingImage(points),
            request.signal,
            () => {},
            "text",
            undefined,
            points,
            language,
            false,
            { width: paper.width, height: paper.height },
          )
        : "";
      if (request.signal.aborted || surface().key !== paper.key) {
        return;
      }
      const text = [paper.text, handwriting].filter(Boolean).join(" ");
      if (text) {
        const pronunciationLanguage =
          language ||
          (/\p{Script=Hiragana}|\p{Script=Katakana}/u.test(text)
            ? "ja-JP"
            : /\p{Script=Hangul}/u.test(text)
            ? "ko-KR"
            : /\p{Script=Han}/u.test(text)
            ? "zh-CN"
            : /[a-z]/i.test(text)
            ? "en-US"
            : getLanguage().code);
        await narrator.speak(text, {
          language: pronunciationLanguage,
          ...("custom" in readService
            ? {
                audio: (signal: AbortSignal) =>
                  synthesizeCustomNarration(text, readService.custom, signal),
              }
            : readService),
        });
        await narrator.finished;
      }
    } catch (error) {
      if (!request.signal.aborted) {
        fail(error);
      }
    } finally {
      if (reading.current === request) {
        reading.current = undefined;
        setReadingId(undefined);
      }
    }
  };
  const uiUnit =
    api.getAppState().width < 620 ? 1.1 : 1 / (window.devicePixelRatio || 1);
  return (
    <>
      {readService &&
        papers.map((paper) => (
          <ButtonBase
            key={paper.id}
            type="button"
            aria-label={t("fcboard.pronunciation")}
            aria-busy={paper.id === readingId}
            disabled={paper.id === readingId || (!paper.text && !paper.hasInk)}
            style={{
              position: "fixed",
              pointerEvents: "auto",
              zIndex: 45,
              left: paper.left - 12,
              top: paper.top - 10,
              transform: "translateX(-50%)",
              width: 44,
              height: 44,
              touchAction: "manipulation",
              color: "#174b3e",
            }}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => void readPaper(paper)}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
              <path fill="currentColor" d="M3 9h4l5-4v14l-5-4H3z" />
              <path
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                d="M15 8q4 4 0 8m3-11q7 7 0 14"
              />
            </svg>
          </ButtonBase>
        ))}
      {view && (
        <div
          data-mindmap-controls
          style={{
            position: "fixed",
            zIndex: 1450,
            left: view.left - 10 * uiUnit,
            top: view.top - 10 * uiUnit,
            width: view.width + 20 * uiUnit,
            height: view.height + 20 * uiUnit,
            border: `${6 * uiUnit}px solid #a9fb78`,
            boxSizing: "border-box",
            borderRadius: 10 * uiUnit,
            transform: `rotate(${view.angle}rad)`,
            pointerEvents: "none",
          }}
        >
          {(
            [
              [
                "delete",
                deleteIcon,
                "mindmap_delete_node",
                "50%",
                `${-10 * uiUnit}px`,
              ],
              [
                "add",
                addIcon,
                "mindmap_add_child",
                `calc(100% + ${10 * uiUnit}px)`,
                "50%",
              ],
              [
                "clear",
                clearIcon,
                "mindmap_clear_node",
                "50%",
                `calc(100% + ${10 * uiUnit}px)`,
              ],
              [
                "move",
                moveIcon,
                "mindmap_move_node",
                `${-10 * uiUnit}px`,
                "50%",
              ],
            ] as const
          ).map(([action, icon, label, left, top]) => (
            <ButtonBase
              key={action}
              style={{ touchAction: "none" }}
              aria-label={t(`fcboard.${label}`)}
              title={t(`fcboard.${label}`)}
              disabled={action === "add" && !view.canAdd}
              onClick={
                action === "move"
                  ? undefined
                  : (event) => {
                      // Touch/pen actions commit on pointer-up. Keep click for
                      // keyboard activation without executing a second time.
                      if (event.detail !== 0) {
                        return;
                      }
                      setError("");
                      void act(action).catch(fail);
                    }
              }
              onPointerUp={
                action === "move"
                  ? undefined
                  : (event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      if (event.button > 0) {
                        return;
                      }
                      setError("");
                      void act(action).catch(fail);
                    }
              }
              onPointerDown={
                action === "move"
                  ? (event) => {
                      if (forwardEraseContact(api, event)) {
                        return;
                      }
                      event.preventDefault();
                      event.stopPropagation();
                      const choice = selected.current;
                      const current = surface();
                      const object =
                        choice &&
                        readInsertions(api).find(
                          (item) => item.id === choice.id,
                        );
                      if (
                        !choice ||
                        !object ||
                        choice.surface !== current.key
                      ) {
                        return;
                      }
                      const node = mindMapNodes(object)[choice.index];
                      drag.current = {
                        selected: choice,
                        original: object,
                        latest: object,
                        before: current.document?.ink.filter(
                          (stroke) => stroke.insertion?.id === object.id,
                        ),
                        pointerId: event.pointerId,
                        x: event.clientX,
                        y: event.clientY,
                        node,
                        scale: view.scale,
                        moved: false,
                      };
                      event.currentTarget.setPointerCapture?.(event.pointerId);
                    }
                  : (event) => {
                      if (forwardEraseContact(api, event)) {
                        return;
                      }
                      event.preventDefault();
                      event.stopPropagation();
                    }
              }
              sx={{
                position: "absolute",
                left,
                top,
                width: 40 * uiUnit,
                height: 40 * uiUnit,
                borderRadius: "50%",
                transform: "translate(-50%,-50%)",
                pointerEvents: "auto",
                touchAction: "none",
                "&:disabled": { opacity: 0.4 },
              }}
            >
              <img
                src={icon}
                alt=""
                style={{ width: "100%", height: "100%" }}
              />
            </ButtonBase>
          ))}
        </div>
      )}
      <TransientMessage message={error} role="alert" className="fc-error" />
    </>
  );
};
