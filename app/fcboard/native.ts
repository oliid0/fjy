import { registerPlugin } from "@capacitor/core";

import type { PageLocalization } from "./pageLocalization";

import type { PluginListenerHandle } from "@capacitor/core";

export type Upload = { id: string; name: string; path: string; size: number };

export type AppScreenFrame = {
  image: string;
  frameId: string;
  width: number;
  height: number;
  window: "whiteboard" | "dialog" | "external";
  packageName?: string;
};

export type SystemWindowDirection =
  | "forward"
  | "backward"
  | "up"
  | "down"
  | "left"
  | "right";

export const captureRegion = (
  rect: Pick<DOMRect, "left" | "top" | "right" | "bottom">,
) => {
  const left = Math.max(0, rect.left);
  const top = Math.max(0, rect.top);
  const right = Math.min(innerWidth, rect.right);
  const bottom = Math.min(innerHeight, rect.bottom);
  if (right > left && bottom > top) {
    return {
      x: left / innerWidth,
      y: top / innerHeight,
      width: (right - left) / innerWidth,
      height: (bottom - top) / innerHeight,
    };
  }
};
export type FactoryTool =
  | "vote"
  | "calculator"
  | "spotlight"
  | "timer"
  | "split"
  | "curtain";
export type FactoryInsertion = "signal";
export type SignalSourceState = {
  open: boolean;
  embedded: boolean;
  available: boolean;
  video:
    | "closed"
    | "connecting"
    | "available"
    | "unavailable"
    | "failed"
    | "blocked"
    | "reset";
  message: string;
  selectedId?: string;
  inputId?: string;
  inputs: {
    id: string;
    label: string;
    state: "connected" | "standby" | "disconnected" | "unavailable";
    selected: boolean;
  }[];
};
export const Classroom = registerPlugin<{
  notePermission(): Promise<void>;
  floatNote(options: {
    id: string;
    epoch: number;
    dismiss: string;
    resize: string;
    image: string;
    x: number;
    y: number;
    width: number;
    height: number;
    viewport: number;
    pen: number;
    color: string;
    alpha: number;
    dashed: boolean;
    rubber: number;
    erase: boolean;
    palmEnabled: boolean;
    palmThreshold: number;
  }): Promise<{
    image?: string;
    bounds?: { x: number; y: number; width: number; height: number };
  }>;
  dismissNote(options: { id: string }): Promise<void>;
  addListener(
    event: "noteBackground",
    listener: (event: { epoch: number }) => void,
  ): Promise<PluginListenerHandle>;
  getAppVersion(): Promise<{ name: string; code: number }>;
  readDocumentClipboard(): Promise<{
    text?: string;
    html?: string;
    image?: { mime: string; data: string };
  }>;
  openDebugSettings(): Promise<{ enabled: boolean }>;
  postAIStream(options: {
    id: string;
    url: string;
    headers: Record<string, string>;
    body: string;
  }): Promise<{ status: number; data: string; stream: boolean }>;
  cancelAIStream(options: { id: string }): Promise<void>;
  addListener(
    event: "aiStream",
    listener: (event: { id: string; chunk: string }) => void,
  ): Promise<PluginListenerHandle>;
  searchBrowser(options: {
    id: string;
    action:
      | "open"
      | "navigate"
      | "layout"
      | "hide"
      | "back"
      | "forward"
      | "reload"
      | "close";
    url?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    viewportWidth?: number;
  }): Promise<void>;
  addListener(
    event: "searchBrowserState",
    listener: (state: {
      id: string;
      url?: string;
      back: boolean;
      forward: boolean;
      loading: boolean;
      error: string;
    }) => void,
  ): Promise<PluginListenerHandle>;
  openWebResource(options: {
    url: string;
    language?: string;
    teaching?: boolean;
    browserKeyword?: string;
  }): Promise<void>;
  addListener(
    event: "webSelection",
    listener: (event: {
      kind: "text" | "image";
      value: string;
      sourceUrl?: string;
      userAgent?: string;
      position?: { x: number; y: number };
    }) => void,
  ): Promise<PluginListenerHandle>;
  webResourceAction(options: {
    action:
      | "read"
      | "click"
      | "set"
      | "key"
      | "scroll"
      | "back"
      | "forward"
      | "reload"
      | "move"
      | "resize"
      | "close";
    control?: string;
    version?: string;
    offset?: number;
    value?: string | number | boolean;
    key?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
  }): Promise<{
    open: boolean;
    loading: boolean;
    version?: string;
    canGoBack: boolean;
    canGoForward: boolean;
    message: string;
    window?: { x: number; y: number; width: number; height: number };
    total?: number;
    offset?: number;
    truncated?: boolean;
    url?: string;
    title?: string;
    text?: string;
    controls?: {
      id: string;
      role: string;
      label: string;
      value?: string;
      checked?: boolean;
      sensitive?: boolean;
      hasValue?: boolean;
      disabled: boolean;
      readonly: boolean;
      bounds: { x: number; y: number; width: number; height: number };
      options?: { value: string; label: string; disabled: boolean }[];
    }[];
  }>;
  getFactoryInsertions(): Promise<{
    available: FactoryInsertion[];
    embedded?: FactoryInsertion[];
  }>;
  openFactoryInsertion(options: {
    insertion: FactoryInsertion;
    preferOps?: boolean;
    language?: string;
  }): Promise<{ embedded: boolean }>;
  signalAction(options: {
    action: "read" | "select" | "reload" | "reset" | "close";
    id?: string;
    language?: string;
  }): Promise<SignalSourceState>;
  startShare(options: {
    pages: string[];
    localization: PageLocalization;
  }): Promise<{ urls: string[] }>;
  setSharePassword(options: { password: string }): Promise<void>;
  stopShare(): Promise<void>;
  sharePages(options: {
    pages: string[];
    format?: "png" | "pdf";
  }): Promise<void>;
  openCalendarEvent(options: {
    title: string;
    start: number;
    end: number;
  }): Promise<{ status: "editorOpened" }>;
  addListener(
    event: "voiceWakeStopped",
    listener: () => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "modelMemoryPressure",
    listener: () => void,
  ): Promise<PluginListenerHandle>;
  checkModelMemory(): Promise<void>;
  modelDefaults(): Promise<{ local: boolean; constrained: boolean }>;
  voiceWakeStatus(): Promise<{ enabled: boolean }>;
  setVoiceWake(options: { enabled: boolean }): Promise<{ enabled: boolean }>;
  voiceCaptureOwner(options: {
    claimed: boolean;
  }): Promise<{ pcmPrefix?: string[] }>;
  voiceOrbState(options: { state: string }): Promise<void>;
  addListener(
    event: "assistantCommand",
    listener: (command: { text: string; toggle: boolean }) => void,
  ): Promise<PluginListenerHandle>;
  inspectSystemWindow(): Promise<{
    packageName: string;
    windowId: number;
    labels: string[];
    inputs: { selector: string; hint?: string; acceptsSubmit: boolean }[];
    scrollAreas: { selector?: string; directions: SystemWindowDirection[] }[];
    truncated: boolean;
  }>;
  clickSystemWindow(options: {
    windowId: number;
    label: string;
  }): Promise<{ clicked: boolean }>;
  scrollSystemWindow(options: {
    windowId: number;
    direction: SystemWindowDirection;
    selector?: string;
  }): Promise<{ dispatched: boolean }>;
  editSystemWindow(options: {
    windowId: number;
    selector: string;
    text: string;
    submit: boolean;
  }): Promise<{ changed: boolean; submitted: boolean }>;
  searchLaunchableApps(options: {
    query: string;
  }): Promise<{ matches: { label: string; packageName: string }[] }>;
  openVoiceIntent(
    options: Record<string, unknown>,
  ): Promise<{ status: "opened" | "dispatched" }>;
  systemVoiceAction(options: { text: string; deviceOnly?: boolean }): Promise<{
    status:
      | "unhandled"
      | "opened"
      | "closed"
      | "completed"
      | "dispatched"
      | "settings_opened"
      | "failed";
  }>;
  exitApp(options: { preserve: boolean }): Promise<void>;
  inspectAppScreen(): Promise<AppScreenFrame>;
  inspectExternalScreen(): Promise<AppScreenFrame>;
  touchExternalScreen(options: {
    taps?: 2;
    id: string;
    frameId: string;
    startX: number;
    startY: number;
    endX?: number;
    endY?: number;
  }): Promise<{
    dispatched: number;
    frameId: string;
    status: "delivered" | "interrupted";
  }>;
  cancelExternalTouch(options: { id: string }): Promise<void>;
  touchAppScreen(options: {
    id: string;
    frameId: string;
    paths: unknown;
    durationMs?: unknown;
    taps?: unknown;
  }): Promise<{
    dispatched: number;
    frameId: string;
    status: "delivered" | "interrupted";
    reason?: string;
  }>;
  cancelAppTouch(options: { id: string }): Promise<void>;
  captureFrame(options?: {
    maxEdge?: number;
    region?: { x: number; y: number; width: number; height: number };
  }): Promise<{ image: string }>;
  addListener(
    event: "fileReceived",
    listener: (file: Upload) => void,
  ): Promise<PluginListenerHandle>;
  setPageLocalization(options: {
    localization: PageLocalization;
  }): Promise<void>;
  startReceiver(options: {
    localization: PageLocalization;
  }): Promise<{ urls: string[] }>;
  stopReceiver(): Promise<void>;
  listUploads(): Promise<{ files: Upload[] }>;
  deleteUpload(options: { id: string }): Promise<void>;
}>("FcboardClassroom");
