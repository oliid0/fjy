import { t } from "@fcboard/fcboard/i18n";
import { createStore, get, set } from "idb-keyval";
import { blobToArrayBuffer } from "@fcboard/fcboard/data/blob";
import { Capacitor } from "@capacitor/core";

import { Classroom as NativeClassroom } from "./native";

import type { TranscriptLine } from "./speech";

export type RecordingMode = "audio" | "camera" | "screen" | "combined";
export type Recording = {
  id: string;
  created: number;
  duration: number;
  mode: RecordingMode;
  blob: Blob;
  transcript: TranscriptLine[];
  cloudTranscript?: boolean;
  embeddedCaptions?: boolean;
  thumbnail?: string;
  summary: string;
};
const store = createStore("fcboard-recordings", "sessions");
type BinaryRecording = Omit<Recording, "blob"> & {
  data: ArrayBuffer;
  mime: string;
};
export const loadRecordings = async (): Promise<Recording[]> => {
  const items =
    (await get<(Recording | BinaryRecording)[]>("recordings", store)) || [];
  return items.map((item) => {
    if ("blob" in item) {
      return item;
    }
    const { data, mime, ...metadata } = item;
    return { ...metadata, blob: new Blob([data], { type: mime }) };
  });
};
export const saveRecordings = async (items: Recording[]) => {
  try {
    await set("recordings", items, store);
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "DataCloneError") {
      throw error;
    }
    // Some older WebViews cannot clone Blob values into IndexedDB. Keep a binary fallback.
    const binary = await Promise.all(
      items.map(async ({ blob, ...metadata }) => ({
        ...metadata,
        data: await blobToArrayBuffer(blob),
        mime: blob.type,
      })),
    );
    await set("recordings", binary, store);
  }
};

export class BoardRecorder {
  private streams: MediaStream[] = [];
  private videos: HTMLVideoElement[] = [];
  private timer?: ReturnType<typeof setInterval>;
  private recorder?: MediaRecorder;
  private started = 0;
  private pausedAt?: number;
  private pausedMs = 0;
  private chunks: Blob[] = [];
  private stopPromise?: Promise<Blob>;
  private captureGeneration = 0;

  previewStream?: MediaStream;
  private cameraPrimary = false;
  caption = "";
  private embeddedCaptions = false;
  private frame?: HTMLCanvasElement;

  swapVideo() {
    this.cameraPrimary = !this.cameraPrimary;
  }

  get audioStream() {
    return this.streams[0];
  }

  cloneAudioStream() {
    const tracks = this.audioStream
      ?.getAudioTracks()
      .filter((track) => track.readyState !== "ended");
    return tracks?.length
      ? new MediaStream(tracks.map((track) => track.clone()))
      : undefined;
  }

  async start(
    mode: RecordingMode,
    onStopped: () => void,
    microphone?: MediaStream,
  ) {
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      throw new Error(
        t(
          "fcboard.recording_is_unavailable_update_system_webview_and_allow_microphone_camera_access",
        ),
      );
    }
    try {
      // Clone the active assistant microphone so stopping recording never stops
      // the long-lived dialogue. Camera capture only requests a video track.
      const sharedTracks = microphone
        ?.getAudioTracks()
        .filter((track) => track.readyState !== "ended");
      const shared = sharedTracks?.length
        ? new MediaStream(
            sharedTracks.map((track) => {
              const clone = track.clone();
              clone.enabled = true;
              return clone;
            }),
          )
        : undefined;
      if (shared) {
        this.streams.push(shared);
      }
      const video =
        mode === "camera" || mode === "combined"
          ? {
              width: { ideal: 1280 },
              height: { ideal: 720 },
              facingMode: "user",
            }
          : false;
      const captured =
        !shared || video
          ? await navigator.mediaDevices.getUserMedia({
              audio: shared
                ? false
                : { echoCancellation: true, noiseSuppression: true },
              video,
            })
          : shared;
      if (captured !== shared) {
        this.streams.push(captured);
      }
      if (shared && captured !== shared) {
        captured.getVideoTracks().forEach((track) => shared.addTrack(track));
      }
      const media = shared || captured;
      if (
        media.getAudioTracks &&
        !media.getAudioTracks().some((track) => track.readyState !== "ended")
      ) {
        throw new Error(
          t(
            "fcboard.the_microphone_did_not_provide_audio_check_permissions_and_the_input_device_then_start_again",
          ),
        );
      }
      let output = media;
      if (
        mode !== "audio" &&
        (mode !== "camera" ||
          typeof HTMLCanvasElement.prototype.captureStream === "function")
      ) {
        const canvas = document.createElement("canvas");
        const viewport = document
          .querySelector(".fcboard")
          ?.getBoundingClientRect();
        const viewportWidth = Math.max(
          1,
          viewport?.width || innerWidth || 1280,
        );
        const viewportHeight = Math.max(
          1,
          viewport?.height || innerHeight || 720,
        );
        const captureScale = Math.min(
          1,
          1280 / Math.max(viewportWidth, viewportHeight),
        );
        canvas.width = Math.max(1, Math.round(viewportWidth * captureScale));
        canvas.height = Math.max(1, Math.round(viewportHeight * captureScale));
        const context = canvas.getContext("2d");
        if (!context || !canvas.captureStream) {
          throw new Error(
            t("fcboard.board_screen_recording_is_unavailable_on_this_device"),
          );
        }
        let camera: HTMLVideoElement | undefined;
        let screen: HTMLVideoElement | undefined;
        if (
          mode !== "camera" &&
          !Capacitor.isNativePlatform() &&
          navigator.mediaDevices.getDisplayMedia
        ) {
          const display = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: false,
          });
          this.streams.push(display);
          screen = document.createElement("video");
          screen.muted = true;
          screen.playsInline = true;
          screen.srcObject = display;
          this.videos.push(screen);
          await screen.play();
          display.getVideoTracks()[0].onended = () => {
            if (this.recorder && this.recorder.state !== "inactive") {
              this.recorder.stop();
            }
          };
        }
        let appFrame: HTMLImageElement | undefined;
        let capturing = false;
        let capturedAt = 0;
        const generation = ++this.captureGeneration;
        if (mode === "combined" || mode === "camera") {
          camera = document.createElement("video");
          camera.muted = true;
          camera.playsInline = true;
          camera.srcObject = media;
          this.videos.push(camera);
          await camera.play();
          if (mode === "camera" && camera.videoWidth && camera.videoHeight) {
            const factor = Math.min(
              1,
              1280 / Math.max(camera.videoWidth, camera.videoHeight),
            );
            canvas.width = Math.round(camera.videoWidth * factor);
            canvas.height = Math.round(camera.videoHeight * factor);
          }
        }
        // Capture the live whiteboard canvas on Android too (getDisplayMedia is not exposed by Android WebView).
        const paint = () => {
          if (this.recorder?.state === "paused") {
            return;
          }
          context.fillStyle = "#fff";
          context.fillRect(0, 0, canvas.width, canvas.height);
          const canvases =
            mode === "camera"
              ? []
              : document.querySelectorAll<HTMLCanvasElement>(
                  ".fcboard .fcboard__canvas",
                );
          const documentOpen = !!document.querySelector(
            ".fc-document-window-view",
          );
          const needsFrame =
            mode !== "camera" &&
            (documentOpen || !!document.querySelector(".fcboard iframe"));
          if (
            Capacitor.isNativePlatform() &&
            needsFrame &&
            !capturing &&
            Date.now() - capturedAt > 150
          ) {
            capturing = true;
            capturedAt = Date.now();
            void NativeClassroom.captureFrame()
              .then(async ({ image }) => {
                const next = new Image();
                next.src = image;
                await next.decode();
                if (generation === this.captureGeneration) {
                  appFrame = next;
                }
              })
              .catch(() => {})
              .finally(() => {
                capturing = false;
              });
          }
          const sources =
            screen && screen.readyState >= 2
              ? [screen]
              : needsFrame && appFrame
              ? [appFrame]
              : Array.from(canvases);
          const draw = (
            source: HTMLCanvasElement | HTMLVideoElement | HTMLImageElement,
            inset: boolean,
          ) => {
            const w =
              source instanceof HTMLVideoElement
                ? source.videoWidth
                : source.width;
            const h =
              source instanceof HTMLVideoElement
                ? source.videoHeight
                : source.height;
            if (!w || !h) {
              return;
            }
            const ratio =
              Math.min(canvas.width / w, canvas.height / h) *
              (inset ? 0.32 : 1);
            const width = w * ratio;
            const height = h * ratio;
            context.drawImage(
              source,
              inset ? canvas.width - width - 12 : (canvas.width - width) / 2,
              inset
                ? canvas.height - height - 12
                : (canvas.height - height) / 2,
              width,
              height,
            );
          };
          const swap =
            (mode === "camera" || this.cameraPrimary) &&
            camera &&
            camera.readyState >= 2;
          if (swap && camera) {
            draw(camera, false);
          }
          sources.forEach((source) => draw(source, !!swap));
          if (!swap && camera && camera.readyState >= 2) {
            draw(camera, true);
          }
          if (this.caption) {
            const font = Math.max(16, Math.round(canvas.height / 24));
            context.font = `500 ${font}px sans-serif`;
            context.textAlign = "center";
            const y = canvas.height - font;
            const width = Math.min(
              canvas.width * 0.92,
              context.measureText(this.caption).width + font,
            );
            context.fillStyle = "rgba(0,0,0,0.65)";
            context.fillRect(
              (canvas.width - width) / 2,
              y - font,
              width,
              font * 1.4,
            );
            context.fillStyle = "#fff";
            context.fillText(
              this.caption,
              canvas.width / 2,
              y,
              Math.max(1, width - font / 2),
            );
            this.embeddedCaptions = true;
          }
        };
        this.frame = canvas;
        paint();
        this.timer = setInterval(paint, 66);
        output = canvas.captureStream(15);
        media.getAudioTracks().forEach((track) => output.addTrack(track));
        this.streams.push(output);
      }
      this.previewStream =
        mode === "camera" ? media : mode === "combined" ? output : undefined;
      const supported = (
        mode === "audio"
          ? ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"]
          : ["video/webm;codecs=vp8,opus", "video/mp4", "video/webm"]
      ).find((mime) => MediaRecorder.isTypeSupported(mime));
      this.recorder = new MediaRecorder(
        output,
        supported ? { mimeType: supported } : undefined,
      );
      this.chunks = [];
      this.recorder.ondataavailable = ({ data }) => {
        if (data.size) {
          this.chunks.push(data);
        }
      };
      this.stopPromise = new Promise<Blob>((resolve, reject) => {
        this.recorder!.onstop = () => {
          const blob = new Blob(this.chunks, { type: this.recorder!.mimeType });
          this.release();
          onStopped();
          blob.size
            ? resolve(blob)
            : reject(
                new Error(t("fcboard.the_recording_is_empty_please_try_again")),
              );
        };
        this.recorder!.onerror = () => {
          this.release();
          onStopped();
          reject(
            new Error(
              t("fcboard.recording_failed_check_storage_and_permissions"),
            ),
          );
        };
      });
      // Keep a handler attached while the user is still recording.
      void this.stopPromise.catch(() => {});
      this.started = Date.now();
      this.pausedAt = undefined;
      this.pausedMs = 0;
      this.recorder.start(1000);
    } catch (error) {
      this.release();
      throw error;
    }
  }

  async stop() {
    if (!this.recorder || !this.stopPromise) {
      throw new Error(t("fcboard.no_active_recording"));
    }
    let thumbnail: string | undefined;
    if (this.frame?.width && this.frame.height) {
      const poster = document.createElement("canvas");
      poster.width = 144;
      poster.height = Math.max(
        1,
        Math.round((144 * this.frame.height) / this.frame.width),
      );
      const context = poster.getContext("2d");
      if (context) {
        try {
          context.drawImage(this.frame, 0, 0, poster.width, poster.height);
          thumbnail = poster.toDataURL("image/jpeg", 0.7);
        } catch {
          // Browser display capture may contain a cross-origin frame.
        }
      }
    }
    const duration =
      ((this.pausedAt ?? Date.now()) - this.started - this.pausedMs) / 1000;
    if (this.recorder.state !== "inactive") {
      this.recorder.stop();
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const blob = await Promise.race([
        this.stopPromise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            this.release();
            reject(
              new Error(
                t("fcboard.recording_failed_check_storage_and_permissions"),
              ),
            );
          }, 8000);
        }),
      ]);
      return {
        blob,
        duration,
        ...(this.embeddedCaptions && { embeddedCaptions: true }),
        ...(thumbnail && { thumbnail }),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  dispose() {
    if (this.recorder && this.recorder.state !== "inactive") {
      this.recorder.stop();
    }
    this.release();
  }
  pause() {
    if (!this.recorder || this.recorder.state !== "recording") {
      throw new Error(t("fcboard.no_active_recording"));
    }
    this.recorder.pause();
    this.pausedAt = Date.now();
  }
  resume() {
    if (!this.recorder || this.recorder.state !== "paused") {
      throw new Error(t("fcboard.no_active_recording"));
    }
    this.recorder.resume();
    this.pausedMs += Date.now() - this.pausedAt!;
    this.pausedAt = undefined;
  }
  private release() {
    this.previewStream = undefined;
    this.frame = undefined;
    this.cameraPrimary = false;
    this.captureGeneration++;
    clearInterval(this.timer);
    this.streams.forEach((stream) =>
      stream.getTracks().forEach((track) => track.stop()),
    );
    this.videos.forEach((video) => {
      video.pause();
      video.srcObject = null;
    });
    this.streams = [];
    this.videos = [];
  }
}

export const timestamp = (time: number) =>
  `${String(Math.floor(time / 60)).padStart(2, "0")}:${String(
    Math.floor(time % 60),
  ).padStart(2, "0")}`;
