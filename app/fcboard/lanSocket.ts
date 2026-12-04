import { Capacitor } from "@capacitor/core";

import { Network } from "./network";

export interface LanSocket {
  readonly readyState: number;
  readonly bufferedAmount?: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  send(text: string): void | Promise<void>;
  close(code?: number, reason?: string): void;
}

/** A dedicated transport adapter; the browser's WebSocket is never patched. */
class NativeLanSocket implements LanSocket {
  readyState = 0;
  onopen: LanSocket["onopen"] = null;
  onmessage: LanSocket["onmessage"] = null;
  onclose: LanSocket["onclose"] = null;
  onerror: LanSocket["onerror"] = null;
  private id = crypto.randomUUID();
  private listener?: { remove(): Promise<void> };

  constructor(url: string) {
    void Network.addListener("peer", (event) => {
      if (event.id !== this.id || this.readyState === 3) {
        return;
      }
      if (event.type === "open") {
        this.readyState = 1;
        this.onopen?.(new Event("open"));
      } else if (event.type === "message") {
        this.onmessage?.(new MessageEvent("message", { data: event.packet }));
      } else {
        this.finish(event.code ?? 1006, event.text ?? "");
      }
    })
      .then(async (listener) => {
        this.listener = listener;
        if (this.readyState === 3) {
          await listener.remove();
          return;
        }
        await Network.connectPeer({ id: this.id, url });
        if (this.readyState === 3) {
          await Network.closePeer({ id: this.id });
        }
      })
      .catch(() => {
        if (this.readyState !== 3) {
          this.onerror?.(new Event("error"));
          this.finish(1006, "");
        }
      });
  }
  private finish(code: number, reason: string) {
    if (this.readyState === 3) {
      return;
    }
    this.readyState = 3;
    void this.listener?.remove().catch(() => {});
    this.onclose?.(new CloseEvent("close", { code, reason }));
  }
  send(text: string) {
    if (this.readyState !== 1) {
      throw new Error("Collaboration connection is not open");
    }
    const operation = Network.sendPeer({ id: this.id, text });
    void operation.catch(() => {
      this.onerror?.(new Event("error"));
      this.close(1006);
    });
    return operation;
  }
  close(code = 1000, reason = "") {
    this.finish(code, reason);
    void Network.closePeer({ id: this.id }).catch(() => {});
  }
}

export const createLanSocket = (url: string): LanSocket =>
  Capacitor.isNativePlatform() ? new NativeLanSocket(url) : new WebSocket(url);

export const sendSceneFrame = async (
  socket: Pick<LanSocket, "readyState" | "bufferedAmount" | "send" | "close">,
  text: string,
) => {
  let deadline = Date.now() + 5000;
  let previous = Infinity;
  // Let SceneSync coalesce edits while a previous file or snapshot drains.
  while (
    socket.readyState === WebSocket.OPEN &&
    (socket.bufferedAmount ?? 0) > 256 * 1024
  ) {
    const queued = socket.bufferedAmount ?? 0;
    if (queued < previous) {
      deadline = Date.now() + 5000;
    }
    previous = queued;
    if (Date.now() >= deadline) {
      socket.close(4000, "Scene send timed out");
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
  if (socket.readyState !== WebSocket.OPEN) {
    throw new Error("Collaboration connection is not open");
  }
  await socket.send(text);
};
