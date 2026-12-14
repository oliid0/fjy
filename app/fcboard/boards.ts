import { createStore, get, set } from "idb-keyval";
import { canvasStrokeColor, DEFAULT_ELEMENT_PROPS } from "@fcboard/common";
import { t } from "@fcboard/fcboard/i18n";
import { validBackgroundImage } from "@fcboard/fcboard/whiteboardBackground";
import { HistoryDelta } from "@fcboard/fcboard/history";
import {
  CaptureUpdateAction,
  getCommonBounds,
  getNonDeletedElements,
  syncInvalidIndices,
  StoreIncrement,
} from "@fcboard/element";

import type {
  FcboardImperativeAPI,
  BinaryFiles,
  AppState,
} from "@fcboard/fcboard/types";
import type { FcboardElement } from "@fcboard/element/types";

import {
  isNativeBoardSession,
  shouldRestoreBoardSession,
} from "../data/boardSession";

import { classroomCommands } from "./commands";
import { isBoardPinned } from "./selectionCapabilities";
import { registerResultPages } from "./resultPages";
import { selectionSignature } from "./selection";
import { contentViewport } from "./board";

export type Board = {
  id: string;
  name: string;
  elements: readonly FcboardElement[];
  files: BinaryFiles;
  view: Pick<
    AppState,
    | "scrollX"
    | "scrollY"
    | "zoom"
    | "viewBackgroundColor"
    | "whiteboardBackground"
    | "whiteboardCustomBackground"
  >;
  updated: number;
};
export type Workspace = {
  active: string;
  boards: Board[];
  // NewSlideBackgroundView: page-local custom image first, HDataSet fallback.
  customBackground?: AppState["whiteboardCustomBackground"];
};
const storage = createStore("fcboard-boards", "workspace");
const recoveryKey = "fcboard-board-recovery";
let sessionWorkspace: Workspace | undefined;
export const readWorkspace = async () => {
  if (isNativeBoardSession()) {
    if (sessionWorkspace || !shouldRestoreBoardSession()) {
      return sessionWorkspace;
    }
    sessionWorkspace = await get<Workspace>("workspace", storage);
    return sessionWorkspace;
  }
  return get<Workspace>("workspace", storage);
};
export const writeWorkspace = (value: Workspace, persist = false) => {
  if (isNativeBoardSession()) {
    sessionWorkspace = value;
    if (!persist) {
      return Promise.resolve();
    }
  }
  return set("workspace", value, storage);
};

const sharePinned = (
  board: Board,
  shared: readonly FcboardElement[],
  currentFiles: BinaryFiles,
  removed: Set<string>,
) => {
  if (!shared.length && !removed.size) {
    return board;
  }
  const byId = new Map(shared.map((item) => [item.id, item]));
  const elements = board.elements
    .filter((item) => !removed.has(item.id))
    .map((item) => {
      const updated = byId.get(item.id);
      byId.delete(item.id);
      return updated || item;
    });
  const files = { ...board.files };
  for (const item of shared) {
    if (item.type === "image" && item.fileId && currentFiles[item.fileId]) {
      files[item.fileId] = currentFiles[item.fileId];
    }
  }
  return {
    ...board,
    elements: syncInvalidIndices(
      [...elements, ...byId.values()].map((item) => ({ ...item })),
    ),
    files,
  };
};

const sameSceneVersions = (
  left: readonly Pick<FcboardElement, "id" | "versionNonce">[],
  right: readonly Pick<FcboardElement, "id" | "versionNonce">[],
) =>
  left.length === right.length &&
  left.every(
    (element, index) =>
      element.id === right[index].id &&
      element.versionNonce === right[index].versionNonce,
  );

/** Save before switching, keep binary assets, and keep undo from crossing boards. */
export class BoardBook {
  value: Workspace = { active: "", boards: [] };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private refreshVisible?: () => void;
  private unsubscribe?: () => void;
  private unobserveScene?: () => void;
  private listeners = new Set<() => void>();
  private writing: Promise<void> = Promise.resolve();
  private switching = false;
  private pendingActive?: string;
  private disposed = false;
  private releaseResultPages?: () => void;
  private releaseResultHistory?: () => void;
  private resultMoves = new Map<
    string,
    { from: string; ids: Set<string>; page: Board; undone: boolean }
  >();
  private discarded?: { previous: Workspace; replacement?: Board };
  get canRestoreDiscarded() {
    return !!this.discarded;
  }
  get visibleActive() {
    return this.pendingActive ?? this.value.active;
  }
  constructor(
    private api: FcboardImperativeAPI,
    private onError: (error: unknown) => void,
    private load = readWorkspace,
    private save = writeWorkspace,
  ) {}

  private capture(name: string, id: string = crypto.randomUUID()): Board {
    const {
      scrollX,
      scrollY,
      zoom,
      viewBackgroundColor,
      whiteboardBackground,
      whiteboardCustomBackground,
    } = this.api.getAppState();
    return {
      id,
      name,
      elements: this.api.getSceneElements(),
      files: this.api.getFiles(),
      view: {
        scrollX,
        scrollY,
        zoom,
        viewBackgroundColor,
        whiteboardBackground,
        whiteboardCustomBackground,
      },
      updated: Date.now(),
    };
  }
  async initialize() {
    const before = this.capture("", "");
    const versions = before.elements.map(({ id, versionNonce }) => ({
      id,
      versionNonce,
    }));
    let needsSave = false;
    const stored = await this.load();
    if (this.disposed) {
      return;
    }
    if (
      stored?.boards.length &&
      stored.boards.some((board) => board.id === stored.active)
    ) {
      this.value = stored;
      // An IndexedDB transaction started by pagehide can be abandoned by reload.
      // Recover only the matching page, never replace the other saved boards.
      if (!isNativeBoardSession()) {
        try {
          const recovery = JSON.parse(
            localStorage.getItem(recoveryKey) || "null",
          ) as Board | null;
          const page =
            recovery && stored.boards.find((board) => board.id === recovery.id);
          if (
            page &&
            recovery &&
            recovery.updated > page.updated &&
            Array.isArray(recovery.elements) &&
            recovery.view
          ) {
            this.value = {
              ...stored,
              active: page.id,
              boards: stored.boards.map((board) =>
                board.id === page.id
                  ? {
                      ...recovery,
                      files: { ...board.files, ...recovery.files },
                    }
                  : board,
              ),
            };
            needsSave = true;
          }
        } catch (error) {
          this.onError(error);
        }
      }
      const active = this.value.boards.find(
        (board) => board.id === this.value.active,
      )!;
      const current = this.capture(active.name, active.id);
      const edited =
        !sameSceneVersions(versions, current.elements) ||
        JSON.stringify(before.view) !== JSON.stringify(current.view) ||
        this.api.getAppState().cursorButton === "down";
      if (edited) {
        // First-frame input belongs to the visible active page. A late IDB read
        // must never reset that stroke or replace edits already made by the user.
        current.files = { ...active.files, ...current.files };
        current.updated = Math.max(current.updated, active.updated + 1);
        this.value = {
          ...this.value,
          boards: this.value.boards.map((board) =>
            board.id === active.id ? current : board,
          ),
        };
        this.api.addFiles(Object.values(active.files));
        needsSave = true;
      } else if (
        sameSceneVersions(active.elements, current.elements) &&
        JSON.stringify(active.view) === JSON.stringify(current.view)
      ) {
        this.api.addFiles(Object.values(active.files));
      } else {
        this.restore(this.value.active);
      }
    } else {
      const first = this.capture(`${t("fcboard.board")} 1`);
      this.value = {
        active: first.id,
        boards: [first],
        customBackground: first.view.whiteboardCustomBackground,
      };
      needsSave = true;
    }
    if (this.disposed) {
      return;
    }
    let sceneChanged = true;
    this.unobserveScene = this.api.onSceneMutation?.(() => {
      sceneChanged = true;
    });
    this.refreshVisible = () => {
      if (this.switching) {
        return;
      }
      const previous = this.value.boards.find(
        (board) => board.id === this.visibleActive,
      );
      if (!previous) {
        return;
      }
      const current = this.capture(previous.name, previous.id);
      const oldView = previous.view;
      if (
        this.unobserveScene &&
        !sceneChanged &&
        current.elements === previous.elements &&
        current.files === previous.files &&
        current.view.scrollX === oldView.scrollX &&
        current.view.scrollY === oldView.scrollY &&
        current.view.zoom.value === oldView.zoom.value &&
        current.view.viewBackgroundColor === oldView.viewBackgroundColor &&
        current.view.whiteboardBackground === oldView.whiteboardBackground &&
        current.view.whiteboardCustomBackground ===
          (oldView.whiteboardCustomBackground ?? this.value.customBackground)
      ) {
        return;
      }
      sceneChanged = false;
      current.updated = Math.max(current.updated, previous.updated + 1);
      const custom = current.view.whiteboardCustomBackground;
      const choseCustom =
        custom !==
          (previous.view.whiteboardCustomBackground ??
            this.value.customBackground) ||
        (current.view.whiteboardBackground?.pattern === 14 &&
          current.view.whiteboardBackground.image === custom &&
          previous.view.whiteboardBackground?.image !== custom);
      if (!choseCustom) {
        // A preview fallback is not a page-local image until it is applied.
        current.view.whiteboardCustomBackground =
          previous.view.whiteboardCustomBackground;
      }
      let boards = this.value.boards.map((board) =>
        board.id === current.id ? current : board,
      );
      if (boards.length > 1) {
        const shared = current.elements.filter(isBoardPinned);
        const previousShared = previous.elements.filter(isBoardPinned);
        if (!sameSceneVersions(shared, previousShared)) {
          const pinnedIds = new Set(shared.map((item) => item.id));
          const removed = new Set(
            previousShared
              .filter((item) => !pinnedIds.has(item.id))
              .map((item) => item.id),
          );
          boards = boards.map((board) =>
            board.id === current.id
              ? current
              : sharePinned(board, shared, current.files, removed),
          );
        }
      }
      this.value = {
        ...this.value,
        customBackground:
          choseCustom && validBackgroundImage(custom)
            ? custom
            : this.value.customBackground,
        boards,
      };
      // Saving serializes every page. Wait for an idle gap instead of cloning
      // the workspace in the middle of a long pen or eraser gesture.
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.flush().catch(this.onError);
      }, 1200);
    };
    this.unsubscribe = this.api.onChange(this.refreshVisible);
    this.releaseResultHistory = this.api.onIncrement?.((increment) => {
      if (
        this.switching ||
        !this.resultMoves.size ||
        !StoreIncrement.isDurable(increment)
      ) {
        return;
      }
      if (!(increment.delta instanceof HistoryDelta)) {
        // A new element edit clears redo, so its abandoned result page must
        // never reappear when the user subsequently erases that original ink.
        if (!increment.delta.elements.isEmpty()) {
          for (const [id, move] of this.resultMoves) {
            if (move.undone) {
              this.resultMoves.delete(id);
            }
          }
        }
        return;
      }
      const current = this.value.boards.find(
        (page) => page.id === this.visibleActive,
      );
      if (!current) {
        return;
      }
      const captured = this.capture(current.name, current.id);
      const present = new Set(captured.elements.map((element) => element.id));
      let moved = false;
      for (const move of this.resultMoves.values()) {
        if (
          move.from !== current.id ||
          ![...move.ids].some((id) => id in increment.change.elements)
        ) {
          continue;
        }
        const restored = [...move.ids].every((id) => present.has(id));
        const removed = [...move.ids].every((id) => !present.has(id));
        if (restored && !move.undone) {
          move.undone = true;
          this.value = {
            ...this.value,
            boards: this.value.boards.filter(
              (page) => page.id !== move.page.id,
            ),
          };
          moved = true;
        } else if (removed && move.undone) {
          move.undone = false;
          const index =
            this.value.boards.findIndex((page) => page.id === move.from) + 1;
          this.value = {
            ...this.value,
            boards: [
              ...this.value.boards.slice(0, index),
              move.page,
              ...this.value.boards.slice(index),
            ],
          };
          moved = true;
        }
      }
      if (moved) {
        this.value = {
          ...this.value,
          boards: this.value.boards.map((page) =>
            page.id === current.id ? captured : page,
          ),
        };
        this.emit();
        void this.flush().catch(this.onError);
      }
    });
    this.releaseResultPages = registerResultPages(this.api, (source, write) =>
      this.placeResultPage(source, write),
    );
    this.emit();
    if (needsSave) {
      await this.flush();
    }
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  /** Render first against a private scene, then move ink and result together.
   * No navigation/invalidation occurs, so sibling model requests keep running.
   */
  private placeResultPage<T>(
    source: readonly FcboardElement[],
    write: (target: FcboardImperativeAPI) => T,
  ): T {
    if (this.disposed || this.switching || this.pendingActive) {
      throw new DOMException("Board changed", "AbortError");
    }
    const previous = this.value.boards.find(
      (page) => page.id === this.value.active,
    );
    if (!previous) {
      throw new DOMException("Board changed", "AbortError");
    }
    const current = this.capture(previous.name, previous.id);
    const ids = new Set(source.map((element) => element.id));
    if (
      selectionSignature(
        current.elements.filter((element) => ids.has(element.id)),
      ) !== selectionSignature(source)
    ) {
      throw new DOMException("Source changed", "AbortError");
    }
    const state = this.api.getAppState();
    const [left, top, right, bottom] = source.length
      ? getCommonBounds(source)
      : [0, 0, 0, 0];
    const viewport = contentViewport(this.api);
    const zoom = Math.min(
      state.zoom.value,
      ((viewport.right - viewport.left) * state.zoom.value * 0.7) /
        Math.max(1, right - left),
      ((viewport.bottom - viewport.top) * state.zoom.value * 0.35) /
        Math.max(1, bottom - top),
    );
    const view = {
      ...current.view,
      zoom: { ...state.zoom, value: zoom as AppState["zoom"]["value"] },
      scrollX: 16 / zoom - left,
      scrollY: 16 / zoom - top,
    };
    let targetState: AppState = { ...state, ...view, selectedElementIds: {} };
    let elements = syncInvalidIndices(
      source.map((element) => ({ ...element })),
    );
    const files = { ...current.files };
    const target: FcboardImperativeAPI = {
      ...this.api,
      getAppState: () => targetState,
      getSceneElements: () => getNonDeletedElements(elements),
      getSceneElementsIncludingDeleted: () => elements,
      getFiles: () => files,
      addFiles: (added) => {
        for (const file of added) {
          files[file.id] = file;
        }
      },
      updateScene: (update) => {
        if (update.elements) {
          elements = syncInvalidIndices(
            update.elements.map((element) => ({ ...element })),
          );
        }
        if (update.appState) {
          targetState = { ...targetState, ...update.appState };
        }
      },
      setActiveTool: (tool) => {
        targetState = {
          ...targetState,
          activeTool:
            tool.type === "custom"
              ? {
                  ...targetState.activeTool,
                  ...tool,
                  type: "custom",
                  customType: tool.customType,
                }
              : { ...targetState.activeTool, ...tool, customType: null },
        };
      },
    };
    // A failed layout leaves both the real source and page book untouched.
    const result = write(target);
    const page: Board = {
      id: crypto.randomUUID(),
      name: `${t("fcboard.board")} ${this.value.boards.length + 1}`,
      elements,
      files,
      view,
      updated: Date.now(),
    };
    const remaining = {
      ...current,
      elements: current.elements.filter((element) => !ids.has(element.id)),
      updated: Math.max(Date.now(), current.updated + 1),
    };
    const pages = this.value.boards.map((item) =>
      item.id === current.id ? remaining : item,
    );
    const index = pages.findIndex((item) => item.id === current.id) + 1;
    this.value = {
      ...this.value,
      boards: [...pages.slice(0, index), page, ...pages.slice(index)],
    };
    if (ids.size) {
      this.resultMoves.set(page.id, {
        from: current.id,
        ids,
        page,
        undone: false,
      });
      this.api.updateScene({
        elements: current.elements.filter((element) => !ids.has(element.id)),
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
    }
    this.emit();
    void this.flush().catch(this.onError);
    return result;
  }
  private emit() {
    this.listeners.forEach((listener) => listener());
  }
  async flush(persist = false) {
    clearTimeout(this.timer);
    this.timer = undefined;
    // Clone now: live element mutations must not change an in-flight persistence operation.
    const snapshot =
      isNativeBoardSession() && !persist
        ? this.value
        : (JSON.parse(JSON.stringify(this.value)) as Workspace);
    this.writing = this.writing
      .catch(() => {})
      .then(() => (persist ? this.save(snapshot, true) : this.save(snapshot)));
    await this.writing;
    if (isNativeBoardSession()) {
      return;
    }
    try {
      const recovery = JSON.parse(
        localStorage.getItem(recoveryKey) || "null",
      ) as Board | null;
      if (
        recovery &&
        snapshot.boards.some(
          (board) =>
            board.id === recovery.id && board.updated >= recovery.updated,
        )
      ) {
        localStorage.removeItem(recoveryKey);
      }
    } catch {
      // A blocked or malformed recovery store must not fail an IndexedDB save.
    }
  }
  /** Serialize once when leaving, rather than delaying ink with per-stroke JSON. */
  checkpoint() {
    if (isNativeBoardSession()) {
      return;
    }
    const page = this.value.boards.find(
      (board) => board.id === this.visibleActive,
    );
    if (!page) {
      return;
    }
    try {
      localStorage.setItem(recoveryKey, JSON.stringify(page));
    } catch {
      // Existing binary assets remain in IndexedDB. Still preserve vector ink
      // and embedded HTML when a large image exceeds the synchronous quota.
      localStorage.setItem(recoveryKey, JSON.stringify({ ...page, files: {} }));
    }
  }
  async settleVisible() {
    if (classroomCommands.has("board.settleInk")) {
      await classroomCommands.execute({ name: "board.settleInk" });
    }
    // Scene commits precede React's onChange, especially on a busy page.
    const page = this.value.boards.find(
      (item) => item.id === this.visibleActive,
    );
    if (page && page.elements !== this.api.getSceneElements()) {
      this.refreshVisible?.();
    }
  }
  private restore(id: string, source?: AbortSignal) {
    const board = this.value.boards.find((item) => item.id === id);
    if (!board) {
      throw new Error(t("fcboard.board_does_not_exist"));
    }
    source?.throwIfAborted();
    this.switching = true;
    try {
      this.resultMoves.clear();
      const previousState = this.api.getAppState();
      classroomCommands.invalidate(source);
      this.api.resetScene({ elements: board.elements });
      const files = Object.values(board.files);
      if (files.length) {
        this.api.addFiles(files);
      }
      this.api.updateScene({
        appState: {
          scrollX: board.view.scrollX,
          scrollY: board.view.scrollY,
          zoom: board.view.zoom,
          viewBackgroundColor: board.view.viewBackgroundColor,
          currentItemStrokeWidth: previousState.currentItemStrokeWidth,
          currentItemOpacity: previousState.currentItemOpacity,
          currentItemPenMode: previousState.currentItemPenMode,
          currentItemInkGradient: previousState.currentItemInkGradient,
          currentItemInkAssist: previousState.currentItemInkAssist,
          whiteboardPenWidths: previousState.whiteboardPenWidths,
          whiteboardBrushVariation: previousState.whiteboardBrushVariation,
          whiteboardHardNib: previousState.whiteboardHardNib,
          whiteboardPenTip: previousState.whiteboardPenTip,
          whiteboardPenTips: previousState.whiteboardPenTips,
          whiteboardPenTipsVersion: previousState.whiteboardPenTipsVersion,
          whiteboardDualPen: previousState.whiteboardDualPen,
          whiteboardThickThreshold: previousState.whiteboardThickThreshold,
          whiteboardFineThreshold: previousState.whiteboardFineThreshold,
          multiStroke: previousState.multiStroke,
          eraserMode: previousState.eraserMode,
          eraserSize: previousState.eraserSize,
          palmEraser: previousState.palmEraser,
          palmEraserThreshold: previousState.palmEraserThreshold,
          whiteboardBackground: board.view.whiteboardBackground,
          whiteboardCustomBackground: validBackgroundImage(
            board.view.whiteboardCustomBackground,
          )
            ? board.view.whiteboardCustomBackground
            : validBackgroundImage(this.value.customBackground)
            ? this.value.customBackground
            : undefined,
          selectedElementIds: {},
          currentItemStrokeColor: [
            DEFAULT_ELEMENT_PROPS.strokeColor,
            "#ffffff",
            "#1e1e1e",
          ].includes(previousState.currentItemStrokeColor)
            ? canvasStrokeColor(
                board.view.viewBackgroundColor,
                previousState.currentItemStrokeColor,
                previousState.viewBackgroundColor,
              )
            : previousState.currentItemStrokeColor,
        },
      });
      this.api.history.clear();
      this.api.setActiveTool({ type: "freedraw" });
    } finally {
      this.switching = false;
    }
  }
  /** Persist the destination while in-flight edits still belong to the visible source page. */
  private async commitWorkspace(next: Workspace, source?: AbortSignal) {
    const previous = this.value;
    if (next.active !== previous.active) {
      const current = this.capture("", previous.active);
      next = {
        ...next,
        boards: next.boards.map((board) =>
          board.id === next.active
            ? sharePinned(
                board,
                current.elements.filter(isBoardPinned),
                current.files,
                new Set(),
              )
            : board,
        ),
      };
    }
    this.pendingActive = previous.active;
    this.value = next;
    try {
      await this.flush();
      source?.throwIfAborted();
    } catch (error) {
      if (this.value.active === next.active) {
        const current = this.value;
        this.value =
          current === next
            ? previous
            : {
                ...previous,
                boards: previous.boards.map(
                  (board) =>
                    current.boards.find((item) => item.id === board.id) ??
                    board,
                ),
              };
        if (source?.aborted) {
          await this.flush();
        }
      }
      throw error;
    } finally {
      this.pendingActive = undefined;
    }
  }
  async switch(id: string, source?: AbortSignal) {
    source?.throwIfAborted();
    if (id === this.value.active) {
      return;
    }
    if (!this.value.boards.some((board) => board.id === id)) {
      throw new Error(t("fcboard.board_does_not_exist"));
    }
    await this.settleVisible();
    source?.throwIfAborted();
    await this.flush();
    source?.throwIfAborted();
    const previous = this.value;
    const next = { ...previous, active: id };
    await this.commitWorkspace(next, source);
    this.restore(id, source);
    this.emit();
  }
  async create(name?: string, source?: AbortSignal) {
    source?.throwIfAborted();
    await this.settleVisible();
    source?.throwIfAborted();
    await this.flush();
    source?.throwIfAborted();
    const board: Board = {
      ...this.capture(
        name?.trim().slice(0, 80) ||
          `${t("fcboard.board")} ${this.value.boards.length + 1}`,
      ),
      elements: [],
      files: {},
      view: {
        ...this.capture("").view,
        whiteboardCustomBackground: this.value.boards.find(
          (item) => item.id === this.value.active,
        )?.view.whiteboardCustomBackground,
        scrollX: 0,
        scrollY: 0,
      },
    };
    const previous = this.value;
    const next = {
      ...previous,
      active: board.id,
      boards: [...previous.boards, board],
    };
    await this.commitWorkspace(next, source);
    this.restore(board.id, source);
    this.emit();
  }
  async importPages(pages: Board[], activeIndex: number, source?: AbortSignal) {
    source?.throwIfAborted();
    const active = pages[activeIndex]?.id;
    if (!active || pages.length > 100) {
      throw new Error("Invalid board pages");
    }
    await this.settleVisible();
    source?.throwIfAborted();
    await this.flush();
    source?.throwIfAborted();
    const previous = this.value;
    const next = {
      ...previous,
      active,
      boards: [...previous.boards, ...pages],
    };
    await this.commitWorkspace(next, source);
    this.restore(active, source);
    this.emit();
  }
  async reorder(ids: readonly string[], source?: AbortSignal) {
    source?.throwIfAborted();
    await this.flush();
    source?.throwIfAborted();
    const boards = this.value.boards;
    if (
      ids.length !== boards.length ||
      new Set(ids).size !== boards.length ||
      ids.some((id) => !boards.some((board) => board.id === id))
    ) {
      throw new Error(t("fcboard.board_reorder_invalid"));
    }
    await this.commitWorkspace(
      {
        ...this.value,
        boards: ids.map((id) => boards.find((board) => board.id === id)!),
      },
      source,
    );
    this.emit();
  }
  async rename(id: string, name: string) {
    const trimmed = name.trim().slice(0, 80);
    if (!trimmed) {
      throw new Error(t("fcboard.enter_a_board_name"));
    }
    const previous = this.value;
    this.value = {
      ...previous,
      boards: previous.boards.map((board) =>
        board.id === id ? { ...board, name: trimmed } : board,
      ),
    };
    try {
      await this.flush();
    } catch (error) {
      this.value = previous;
      throw error;
    }
    this.emit();
  }
  async discard(id: string, source?: AbortSignal) {
    await this.discardMany([id], source);
  }
  /** Delete the chosen pages in one durable transaction; never expose an empty book. */
  async discardMany(ids: readonly string[], source?: AbortSignal) {
    source?.throwIfAborted();
    const selected = new Set(ids);
    if (
      !selected.size ||
      selected.size !== ids.length ||
      ids.some((id) => !this.value.boards.some((board) => board.id === id))
    ) {
      throw new Error(t("fcboard.board_does_not_exist"));
    }
    await this.settleVisible();
    source?.throwIfAborted();
    await this.flush();
    source?.throwIfAborted();
    const previous = this.value;
    const boards = previous.boards.filter((board) => !selected.has(board.id));
    let replacement: Board | undefined;
    if (!boards.length) {
      replacement = {
        ...this.capture(`${t("fcboard.board")} 1`),
        elements: [],
        files: {},
        view: { ...this.capture("").view, scrollX: 0, scrollY: 0 },
      };
      boards.push(replacement);
    }
    const oldIndex = previous.boards.findIndex(
      (board) => board.id === previous.active,
    );
    const active = selected.has(previous.active)
      ? boards[Math.min(oldIndex, boards.length - 1)].id
      : previous.active;
    await this.commitWorkspace({ ...previous, active, boards }, source);
    this.discarded = { previous, replacement };
    if (active !== previous.active) {
      this.restore(active, source);
    }
    this.emit();
  }
  /** Restore the last removal without overwriting ink written on surviving pages. */
  async restoreDiscarded(source?: AbortSignal) {
    source?.throwIfAborted();
    const removal = this.discarded;
    if (!removal) {
      return;
    }
    await this.settleVisible();
    source?.throwIfAborted();
    await this.flush();
    source?.throwIfAborted();
    const current = this.value;
    const boards = removal.previous.boards.map(
      (previous) =>
        current.boards.find((board) => board.id === previous.id) ?? previous,
    );
    for (const board of current.boards) {
      const untouchedReplacement =
        board.id === removal.replacement?.id &&
        board.updated === removal.replacement.updated &&
        !board.elements.length;
      if (
        !untouchedReplacement &&
        !boards.some((previous) => previous.id === board.id)
      ) {
        boards.push(board);
      }
    }
    const active = removal.previous.active;
    await this.commitWorkspace({ ...current, active, boards }, source);
    this.discarded = undefined;
    if (active !== current.active) {
      this.restore(active, source);
    }
    this.emit();
  }
  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    this.unsubscribe?.();
    this.unobserveScene?.();
    this.releaseResultPages?.();
    this.releaseResultHistory?.();
  }
}
