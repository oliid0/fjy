import { t } from "@fcboard/fcboard/i18n";
import { CaptureUpdateAction, restoreElements } from "@fcboard/fcboard";
import { canvasStrokeColor } from "@fcboard/common";
import { flushSync } from "react-dom";
import {
  reconcileElements,
  shouldDiscardRemoteElement,
} from "@fcboard/fcboard/data/reconcile";
import { centerScrollOn } from "@fcboard/fcboard/scene/scroll";
import { validWhiteboardBackground } from "@fcboard/fcboard/whiteboardBackground";
import { newElementWith } from "@fcboard/element";

import type { WhiteboardBackground } from "@fcboard/fcboard/whiteboardBackground";

import type { RemoteFcboardElement } from "@fcboard/fcboard/data/reconcile";
import type { OrderedFcboardElement } from "@fcboard/element/types";
import type {
  AppState,
  BinaryFiles,
  FcboardImperativeAPI,
  NormalizedZoomValue,
} from "@fcboard/fcboard/types";

type BoardViewport = { x: number; y: number; width: number; height: number };
export type BoardMargins = {
  left: number;
  top: number;
  width: number;
  height: number;
  insetX: number;
  insetY: number;
};

const validViewport = ({ x, y, width, height }: BoardViewport) =>
  [x, y, width, height, x + width, y + height].every(Number.isFinite) &&
  width > 0 &&
  height > 0;

const sameViewport = (a?: BoardViewport, b?: BoardViewport) =>
  a?.x === b?.x &&
  a?.y === b?.y &&
  a?.width === b?.width &&
  a?.height === b?.height;

export type ScenePacket = {
  kind: "scene" | "initial";
  page?: { id: string; epoch: number };
  viewport?: BoardViewport;
  document?: SharedDocument;
  elements: readonly OrderedFcboardElement[];
  files: BinaryFiles;
  background?: {
    color: string;
    clock: number;
    client: string;
    pattern?: WhiteboardBackground | null;
  };
};
export type SharedDocument = {
  id: string;
  name: string;
  mimeType: string;
  page: number;
  dataURL?: string;
  view?: SharedDocumentView;
};
export type SharedDocumentView = {
  zoom: number;
  scroll: number;
  animation: number;
  animate: boolean;
};
export type SceneSyncAPI = Pick<
  FcboardImperativeAPI,
  | "getAppState"
  | "getFiles"
  | "getSceneElementsIncludingDeleted"
  | "onChange"
  | "onPointerUp"
  | "resetScene"
  | "history"
  | "addFiles"
  | "updateScene"
> &
  Partial<Pick<FcboardImperativeAPI, "onInkProgress">>;
const stamp = (element: OrderedFcboardElement) =>
  `${element.version}:${element.versionNonce}:${element.isDeleted}`;
const newer = (
  a: NonNullable<ScenePacket["background"]>,
  b?: ScenePacket["background"],
) => !b || a.clock > b.clock || (a.clock === b.clock && a.client > b.client);

/** A transport-independent adapter, sharing the original conflict/history implementation. */
export class SceneSync {
  private known = new Map<string, string>();
  private files = new Set<string>();
  private background: NonNullable<ScenePacket["background"]>;
  private clock = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private stop?: () => void;
  private stopPointer?: () => void;
  private stopInk?: () => void;
  private frame?: number;
  private incoming?: {
    packet: ScenePacket;
    elements: Map<string, OrderedFcboardElement>;
  };
  private resend = new Set<string>();
  private cancelledInk = new Map<string, OrderedFcboardElement>();
  private pendingFull = false;
  private pending = false;
  private disposed = false;
  private applying = false;
  private sending = false;
  private page?: ScenePacket["page"];
  private viewport?: BoardViewport;
  private margins?: BoardMargins;
  private authoritative = false;
  private client = crypto.randomUUID();

  constructor(
    private api: SceneSyncAPI,
    private send: (packet: ScenePacket) => Promise<void>,
    private onError: (error: unknown) => void,
    private shareViewport = true,
    private onMargins?: (margins?: BoardMargins) => void,
  ) {
    this.background = {
      color: api.getAppState().viewBackgroundColor,
      pattern: api.getAppState().whiteboardBackground ?? null,
      clock: 0,
      client: this.client,
    };
  }
  private hostViewport(state: AppState) {
    if (!this.shareViewport || !this.authoritative) {
      return;
    }
    const viewport = {
      x: -state.scrollX,
      y: -state.scrollY,
      width: state.width / state.zoom.value,
      height: state.height / state.zoom.value,
    };
    return validViewport(viewport) ? viewport : undefined;
  }
  private guestCamera(state: AppState, reset = false) {
    const viewport = this.viewport;
    if (!this.shareViewport || this.authoritative || !viewport) {
      return;
    }
    // Fit the whole shared rectangle with a single scale, even on portrait screens.
    const scale = Math.min(
      state.width / viewport.width,
      state.height / viewport.height,
    );
    if (!Number.isFinite(scale) || scale <= 0) {
      return;
    }
    if (this.onMargins) {
      const margins = {
        left: state.offsetLeft,
        top: state.offsetTop,
        width: state.width,
        height: state.height,
        insetX: Math.max(0, (state.width - viewport.width * scale) / 2),
        insetY: Math.max(0, (state.height - viewport.height * scale) / 2),
      };
      const previous = this.margins;
      if (
        !previous ||
        (Object.keys(margins) as (keyof BoardMargins)[]).some(
          (key) => previous[key] !== margins[key],
        )
      ) {
        this.margins = margins;
        this.onMargins(margins);
      }
    }
    const zoom = { value: scale as NormalizedZoomValue };
    const scroll = centerScrollOn({
      scenePoint: {
        x: viewport.x + viewport.width / 2,
        y: viewport.y + viewport.height / 2,
      },
      viewportDimensions: state,
      zoom,
    });
    if (
      reset ||
      scale !== state.zoom.value ||
      scroll.scrollX !== state.scrollX ||
      scroll.scrollY !== state.scrollY
    ) {
      return { ...scroll, zoom };
    }
  }
  snapshot(): ScenePacket {
    const viewport = this.hostViewport(this.api.getAppState());
    return {
      kind: "scene",
      ...(this.page ? { page: this.page } : {}),
      ...(viewport ? { viewport } : {}),
      elements: this.api.getSceneElementsIncludingDeleted(),
      files: this.api.getFiles(),
      background: this.background,
    };
  }
  /** Host navigation starts a new scene epoch, including when returning to an earlier board. */
  hostPage(id: string, epoch = (this.page?.epoch ?? -1) + 1) {
    this.authoritative = true;
    if (this.page?.id === id) {
      return false;
    }
    this.page = { id, epoch };
    this.clearIncoming();
    clearTimeout(this.timer);
    this.timer = undefined;
    this.known.clear();
    this.files.clear();
    this.resend.clear();
    this.cancelledInk.clear();
    this.pendingFull = false;
    this.viewport = undefined;
    this.background = {
      color: this.api.getAppState().viewBackgroundColor,
      pattern: this.api.getAppState().whiteboardBackground ?? null,
      clock: ++this.clock,
      client: this.client,
    };
    return true;
  }
  start() {
    let editing = new Set<string>();
    const schedule = () => {
      if (!this.timer) {
        this.timer = setTimeout(() => {
          this.timer = undefined;
          const camera = this.guestCamera(this.api.getAppState());
          if (camera) {
            this.api.updateScene({
              appState: camera,
              captureUpdate: CaptureUpdateAction.NEVER,
            });
          }
          this.flush();
        }, 16);
      }
    };
    this.stop = this.api.onChange((_, state) => {
      if (!this.applying) {
        const next = new Set(
          [
            state.newElement?.id,
            state.resizingElement?.id,
            state.editingTextElement?.id,
          ].filter((id): id is string => !!id),
        );
        for (const id of editing) {
          if (!next.has(id)) {
            this.resend.add(id);
          }
        }
        editing = next;
        schedule();
      }
    });
    this.stopPointer = this.api.onPointerUp(schedule);
    this.stopInk = this.api.onInkProgress?.((element, phase) => {
      if (phase === "cancel" && this.known.has(element.id)) {
        const draft = this.api
          .getSceneElementsIncludingDeleted()
          .find(({ id }) => id === element.id);
        if (draft) {
          this.cancelledInk.set(
            draft.id,
            newElementWith(draft, { isDeleted: true }),
          );
        }
      }
      schedule();
    });
  }
  flush(full = false) {
    if (this.disposed) {
      return;
    }
    this.pendingFull ||= full;
    if (this.sending) {
      this.pending = true;
      return;
    }
    full = this.pendingFull;
    this.pending = false;
    this.pendingFull = false;
    const all = this.api.getSceneElementsIncludingDeleted();
    const elements = [...all, ...this.cancelledInk.values()].filter(
      (el) =>
        full || this.resend.has(el.id) || this.known.get(el.id) !== stamp(el),
    );
    this.resend.clear();
    const files = Object.fromEntries(
      Object.entries(this.api.getFiles()).filter(
        ([id]) => full || !this.files.has(id),
      ),
    );
    const state = this.api.getAppState();
    const viewport = this.hostViewport(state);
    const changedViewport = viewport && !sameViewport(viewport, this.viewport);
    const color = state.viewBackgroundColor;
    const pattern = state.whiteboardBackground ?? null;
    const changedColor =
      this.background.color !== color ||
      (this.background.pattern !== pattern &&
        (this.background.pattern?.pattern !== pattern?.pattern ||
          this.background.pattern?.width !== pattern?.width ||
          this.background.pattern?.height !== pattern?.height ||
          this.background.pattern?.image !== pattern?.image));
    if (changedColor) {
      this.background = {
        color,
        pattern,
        clock: ++this.clock,
        client: this.client,
      };
    }
    if (
      !full &&
      !elements.length &&
      !Object.keys(files).length &&
      !changedColor &&
      !changedViewport
    ) {
      return;
    }
    for (const el of elements) {
      this.known.set(el.id, stamp(el));
    }
    Object.keys(files).forEach((id) => this.files.add(id));
    const packet: ScenePacket = {
      kind: "scene",
      ...(this.page ? { page: this.page } : {}),
      ...(viewport && (full || changedViewport) ? { viewport } : {}),
      elements,
      files,
      ...(full || changedColor ? { background: this.background } : {}),
    };
    if (viewport) {
      this.viewport = viewport;
    }
    this.sending = true;
    void Promise.resolve()
      .then(() => (this.disposed ? undefined : this.send(packet)))
      .then(
        () => {
          this.sending = false;
          if (this.pending) {
            this.flush();
          }
        },
        (error) => {
          this.sending = false;
          this.known.clear();
          this.files.clear();
          if (this.authoritative) {
            this.viewport = undefined;
          }
          this.onError(error);
        },
      );
  }
  private clearIncoming() {
    if (this.frame !== undefined) {
      cancelAnimationFrame(this.frame);
    }
    this.frame = undefined;
    this.incoming = undefined;
  }

  queueDelta(packet: ScenePacket) {
    if (this.disposed) {
      return;
    }
    if (
      packet.page?.id !== this.page?.id ||
      packet.page?.epoch !== this.page?.epoch ||
      !Array.isArray(packet.elements) ||
      packet.elements.length > 50000 ||
      !packet.files ||
      typeof packet.files !== "object"
    ) {
      this.receive(packet);
      return;
    }
    const incoming: NonNullable<SceneSync["incoming"]> = (this.incoming ??= {
      packet: {
        kind: "scene",
        page: packet.page,
        elements: [],
        files: Object.create(null),
      },
      elements: new Map(),
    });
    if (packet.viewport) {
      incoming.packet.viewport = packet.viewport;
    }
    if (
      packet.background &&
      newer(packet.background, incoming.packet.background)
    ) {
      incoming.packet.background = packet.background;
    }
    Object.assign(incoming.packet.files, packet.files);
    for (const element of packet.elements) {
      const old = incoming.elements.get(element.id);
      if (
        !old ||
        element.version > old.version ||
        (element.version === old.version &&
          element.versionNonce < old.versionNonce)
      ) {
        incoming.elements.set(element.id, element);
      }
    }
    this.frame ??= requestAnimationFrame(() => {
      this.clearIncoming();
      try {
        this.receive({
          ...incoming.packet,
          elements: [...incoming.elements.values()],
        });
      } catch (error) {
        this.onError(error);
      }
    });
  }

  receive(packet: ScenePacket, replace = false) {
    if (this.disposed) {
      return;
    }
    if (
      !Array.isArray(packet.elements) ||
      packet.elements.length > 50000 ||
      !packet.files ||
      typeof packet.files !== "object"
    ) {
      throw new Error(t("fcboard.invalid_sync_data"));
    }
    if (
      packet.page &&
      (typeof packet.page.id !== "string" ||
        !packet.page.id ||
        packet.page.id.length > 128 ||
        !Number.isSafeInteger(packet.page.epoch) ||
        packet.page.epoch < 0)
    ) {
      throw new Error(t("fcboard.invalid_sync_data"));
    }
    const changedPage =
      packet.page?.id !== this.page?.id ||
      packet.page?.epoch !== this.page?.epoch;
    if (changedPage) {
      if (
        this.authoritative ||
        !packet.page ||
        (this.page && packet.page.epoch <= this.page.epoch)
      ) {
        return;
      }
      this.page = { id: packet.page.id, epoch: packet.page.epoch };
      this.known.clear();
      this.files.clear();
      this.resend.clear();
      this.cancelledInk.clear();
      this.pendingFull = false;
      this.viewport = undefined;
      if (!packet.viewport && this.margins) {
        this.margins = undefined;
        this.onMargins?.();
      }
      clearTimeout(this.timer);
      this.timer = undefined;
      replace = true;
    }
    if (changedPage || packet.kind === "initial") {
      this.clearIncoming();
    }
    if (
      this.shareViewport &&
      !this.authoritative &&
      packet.viewport !== undefined
    ) {
      if (!packet.viewport || !validViewport(packet.viewport)) {
        throw new Error(t("fcboard.invalid_sync_data"));
      }
      this.viewport = packet.viewport;
    }
    const local = replace ? [] : this.api.getSceneElementsIncludingDeleted();
    const state = this.api.getAppState();
    const byId = new Map(local.map((element) => [element.id, element]));
    const incoming = packet.elements.filter(
      (element) =>
        !shouldDiscardRemoteElement(
          state,
          byId.get(element.id) ??
            (element.isDeleted ? undefined : this.cancelledInk.get(element.id)),
          element as RemoteFcboardElement,
        ),
    );
    const existingFiles = replace ? {} : this.api.getFiles();
    const files = Object.values(packet.files).filter(
      (file) => !existingFiles[file.id],
    );
    const color = packet.background;
    const background =
      color &&
      Number.isSafeInteger(color.clock) &&
      typeof color.color === "string" &&
      typeof color.client === "string" &&
      (color.pattern == null || validWhiteboardBackground(color.pattern))
        ? color
        : undefined;
    const changedBackground =
      background && (replace || newer(background, this.background));
    const camera = this.guestCamera(state, changedPage);
    if (
      !replace &&
      !incoming.length &&
      !files.length &&
      !changedBackground &&
      !camera
    ) {
      return;
    }
    if (!replace) {
      this.flush();
    }
    const remote = restoreElements(incoming, null, {
      refreshDimensions: false,
      repairBindings: false,
    }) as unknown as RemoteFcboardElement[];
    const elements =
      replace || remote.length
        ? reconcileElements(local, remote, state)
        : undefined;
    this.applying = true;
    try {
      const received = new Map(remote.map((el) => [el.id, stamp(el)]));
      for (const el of elements ?? []) {
        if (received.get(el.id) === stamp(el)) {
          this.known.set(el.id, stamp(el));
          this.cancelledInk.delete(el.id);
        }
      }
      Object.keys(packet.files).forEach((id) => this.files.add(id));
      if (background) {
        this.clock = Math.max(this.clock, background.clock);
        if (replace || newer(background, this.background)) {
          this.background = background;
        }
      }
      flushSync(() => {
        if (changedPage) {
          this.api.resetScene();
          this.api.history.clear();
        }
        if (files.length) {
          this.api.addFiles(files);
        }
        this.api.updateScene({
          elements,
          appState: {
            ...camera,
            viewBackgroundColor: this.background.color,
            whiteboardBackground: this.background.pattern ?? undefined,
            ...(this.background.pattern?.image
              ? { whiteboardCustomBackground: this.background.pattern.image }
              : {}),
            currentItemStrokeColor:
              this.background.color !==
              this.api.getAppState().viewBackgroundColor
                ? canvasStrokeColor(
                    this.background.color,
                    this.api.getAppState().currentItemStrokeColor,
                    this.api.getAppState().viewBackgroundColor,
                  )
                : this.api.getAppState().currentItemStrokeColor,
          },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      });
    } finally {
      this.applying = false;
    }
  }
  dispose() {
    this.disposed = true;
    this.clearIncoming();
    clearTimeout(this.timer);
    this.stop?.();
    this.stopPointer?.();
    this.stopInk?.();
    if (this.margins) {
      this.margins = undefined;
      this.onMargins?.();
    }
  }
}
