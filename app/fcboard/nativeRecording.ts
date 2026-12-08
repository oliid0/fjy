import { registerPlugin } from "@capacitor/core";
import { t } from "@fcboard/fcboard/i18n";

import { recordingBridge } from "./recordingBridge";

import type { PluginListenerHandle } from "@capacitor/core";
import type { MediaBounds } from "./builtinNative";
import type { RecordingMode } from "./recording";
import type { StoredRecordingTrack } from "./recordingBridge";

export type RecordingPCMSource = {
  listenPCM: (listener: (pcm: string, rate: number) => void) => () => void;
};

type Media = {
  blob: StoredRecordingTrack;
  cameraBlob?: StoredRecordingTrack;
  duration: number;
  thumbnail?: string;
};

type CaptureResult = Partial<Media> & {
  id: string;
  error?: string;
  discarded?: boolean;
};

export const nativeRecording = registerPlugin<{
  start(args: { id: string; mode: RecordingMode }): Promise<void>;
  control(args: {
    id: string;
    action: "stop" | "pause" | "resume" | "discard";
  }): Promise<void>;
  preview(args: {
    id: string;
    bounds?: MediaBounds;
    occlusion?: MediaBounds;
  }): Promise<{ aspect?: number }>;
  acknowledge(args: { id: string }): Promise<void>;
  addListener(
    name: "recordingAudio",
    listener: (event: { id: string; pcm: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    name: "recordingCameraFormat",
    listener: (event: { id: string; aspect: number }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    name: "recordingFinished",
    listener: (event: CaptureResult) => void,
  ): Promise<PluginListenerHandle>;
}>("FcboardRecordingCapture");

export class NativeRecording implements RecordingPCMSource {
  readonly id = crypto.randomUUID();
  private listener?: (pcm: string, rate: number) => void;
  private result?: Promise<Media>;
  private handles: PluginListenerHandle[] = [];
  private buffered: string[] = [];
  private paused = false;
  private discarded = false;
  private stopping = false;
  private settled = false;
  private rejectResult?: (reason: unknown) => void;

  constructor(readonly mode: RecordingMode) {}

  listenPCM(listener: (pcm: string, rate: number) => void) {
    this.listener = listener;
    for (const pcm of this.buffered) {
      listener(pcm, 16000);
    }
    this.buffered = [];
    return () => {
      if (this.listener === listener) {
        this.listener = undefined;
      }
    };
  }

  async start(onStopped: () => void) {
    let resolve!: (value: Media) => void;
    let reject!: (reason: unknown) => void;
    this.result = new Promise<Media>((done, failed) => {
      resolve = done;
      reject = failed;
    });
    void this.result.catch(() => {});
    this.rejectResult = reject;
    try {
      this.handles.push(
        await nativeRecording.addListener("recordingFinished", (event) => {
          if (event.id !== this.id) {
            return;
          }
          if (this.discarded) {
            void Promise.allSettled(
              [event.blob, event.cameraBlob].flatMap((track) =>
                track
                  ? [
                      recordingBridge.deleteStored({
                        storedId: track.storedId,
                        mime: track.type,
                      }),
                    ]
                  : [],
              ),
            );
          }
          this.removeListeners();
          this.settled = true;
          if (
            this.discarded ||
            event.discarded ||
            !event.blob ||
            event.duration === undefined
          ) {
            reject(new Error(event.error || t("fcboard.no_active_recording")));
          } else {
            resolve({
              blob: event.blob,
              cameraBlob: event.cameraBlob,
              duration: event.duration,
              thumbnail: event.thumbnail,
            });
          }
          if (!this.stopping && !this.discarded) {
            onStopped();
          }
        }),
      );
      this.handles.push(
        await nativeRecording.addListener("recordingAudio", (event) => {
          if (event.id !== this.id) {
            return;
          }
          void nativeRecording.acknowledge({ id: this.id }).catch(() => {});
          if (this.listener) {
            this.listener(event.pcm, 16000);
          } else if (this.paused) {
            // Keep the most recent two seconds available for a wake command.
            this.buffered.push(event.pcm);
            let size = this.buffered.reduce(
              (total, pcm) => total + pcm.length,
              0,
            );
            while (size > 86000 && this.buffered.length > 1) {
              size -= this.buffered.shift()!.length;
            }
          } else if (this.buffered.length < 50) {
            this.buffered.push(event.pcm);
          }
        }),
      );
      if (this.discarded) {
        throw new DOMException("Recording cancelled", "AbortError");
      }
      await nativeRecording.start({ id: this.id, mode: this.mode });
    } catch (error) {
      this.rejectResult?.(error);
      this.removeListeners();
      throw error;
    }
  }

  async stop() {
    if (!this.result) {
      throw new Error(t("fcboard.no_active_recording"));
    }
    if (!this.settled && !this.stopping) {
      this.stopping = true;
      try {
        await nativeRecording.control({ id: this.id, action: "stop" });
      } catch (error) {
        this.rejectResult?.(error);
      }
    }
    return this.result;
  }

  async pause() {
    await nativeRecording.control({ id: this.id, action: "pause" });
    this.paused = true;
  }
  async resume() {
    this.buffered = [];
    this.paused = false;
    try {
      await nativeRecording.control({ id: this.id, action: "resume" });
    } catch (error) {
      this.paused = true;
      throw error;
    }
  }

  dispose() {
    this.discarded = true;
    if (!this.settled) {
      void nativeRecording
        .control({ id: this.id, action: "discard" })
        .catch(() => this.removeListeners());
    }
  }

  private removeListeners() {
    for (const handle of this.handles.splice(0)) {
      void handle.remove().catch(() => {});
    }
    this.listener = undefined;
    this.buffered = [];
  }
}
