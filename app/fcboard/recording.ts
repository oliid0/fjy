import { t } from "@fcboard/fcboard/i18n";
import { createStore, get, set } from "idb-keyval";
import { blobToArrayBuffer } from "@fcboard/fcboard/data/blob";
import { Capacitor } from "@capacitor/core";

import { NativeRecording } from "./nativeRecording";
import { isStoredRecordingTrack, recordingBridge } from "./recordingBridge";
import { openRecordingSink } from "./recordingSink";

import type { RecordingTrack, StoredRecordingTrack } from "./recordingBridge";
import type { TranscriptLine } from "./speech";

export type RecordingMode = "audio" | "camera" | "screen" | "combined";
export type Recording = {
  id: string;
  created: number;
  title?: string;
  duration: number;
  mode: RecordingMode;
  blob: RecordingTrack;
  cameraBlob?: RecordingTrack;
  transcript: TranscriptLine[];
  cloudTranscript?: boolean;
  thumbnail?: string;
  summary: string;
};
const store = createStore("fcboard-recordings", "sessions");
type BinaryRecording = Omit<Recording, "blob" | "cameraBlob"> & {
  data: ArrayBuffer | StoredRecordingTrack;
  mime: string;
  camera?: { data: ArrayBuffer | StoredRecordingTrack; mime: string };
};
const fromStoredData = (
  data: ArrayBuffer | StoredRecordingTrack,
  type: string,
) => ("storedId" in data ? data : new Blob([data], { type }));

const binaryTrack = (track: RecordingTrack) =>
  isStoredRecordingTrack(track) ? track : blobToArrayBuffer(track);

const deleteTrack = async (track: RecordingTrack) => {
  if (isStoredRecordingTrack(track)) {
    await recordingBridge.deleteStored({
      storedId: track.storedId,
      mime: track.type,
    });
  }
};

export const deleteRecordingTracks = async ({
  blob,
  cameraBlob,
}: Recording) => {
  await Promise.all([deleteTrack(blob), cameraBlob && deleteTrack(cameraBlob)]);
};

export const loadRecordings = async (): Promise<Recording[]> => {
  const items =
    (await get<(Recording | BinaryRecording)[]>("recordings", store)) || [];
  return items.map((item) => {
    if ("blob" in item) {
      return item;
    }
    const { data, mime, camera, ...metadata } = item;
    return {
      ...metadata,
      blob: fromStoredData(data, mime),
      ...(camera && {
        cameraBlob: fromStoredData(camera.data, camera.mime),
      }),
    };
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
      items.map(async ({ blob, cameraBlob, ...metadata }) => ({
        ...metadata,
        data: await binaryTrack(blob),
        mime: blob.type,
        ...(cameraBlob && {
          camera: {
            data: await binaryTrack(cameraBlob),
            mime: cameraBlob.type,
          },
        }),
      })),
    );
    await set("recordings", binary, store);
  }
};

export class BoardRecorder {
  private streams: MediaStream[] = [];
  private videos: HTMLVideoElement[] = [];
  private recorder?: MediaRecorder;
  private started = 0;
  private pausedAt?: number;
  private pausedMs = 0;
  private cameraRecorder?: MediaRecorder;
  private stopPromise?: Promise<{
    blob: RecordingTrack;
    cameraBlob?: RecordingTrack;
  }>;
  native?: NativeRecording;

  previewStream?: MediaStream;
  cameraStream?: MediaStream;
  private frame?: HTMLVideoElement;

  private microphone?: MediaStream;

  constructor(mode?: RecordingMode) {
    if (mode && Capacitor.getPlatform() === "android") {
      this.native = new NativeRecording(mode);
    }
  }

  get audioStream() {
    return this.microphone;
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
    if (Capacitor.getPlatform() === "android") {
      if (this.native?.mode !== mode) {
        this.native = new NativeRecording(mode);
      }
      return this.native.start(onStopped);
    }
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
    const sinks: Awaited<ReturnType<typeof openRecordingSink>>[] = [];
    try {
      let display: MediaStream | undefined;
      if (mode === "screen" || mode === "combined") {
        if (!navigator.mediaDevices.getDisplayMedia) {
          throw new Error(
            t("fcboard.board_screen_recording_is_unavailable_on_this_device"),
          );
        }
        display = await navigator.mediaDevices.getDisplayMedia({
          video: { width: { ideal: 1280 }, frameRate: { ideal: 20 } },
          audio: false,
        });
        this.streams.push(display);
      }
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
              frameRate: { ideal: 24 },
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
      this.microphone = media;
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
      let cameraStream: MediaStream | undefined;
      if (mode === "camera" || mode === "combined") {
        if (
          !media.getVideoTracks().some((track) => track.readyState !== "ended")
        ) {
          throw new Error(
            t("fcboard.recording_failed_check_storage_and_permissions"),
          );
        }
        cameraStream = new MediaStream(media.getVideoTracks());
      }
      if (mode === "camera") {
        const camera = document.createElement("video");
        camera.muted = true;
        camera.playsInline = true;
        camera.srcObject = cameraStream!;
        this.videos.push(camera);
        await camera.play();
        this.frame = camera;
      }
      if (display) {
        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.srcObject = display;
        this.videos.push(video);
        await video.play();
        this.frame = video;
        const screen = display.getVideoTracks()[0];
        if (!screen) {
          throw new Error(
            t("fcboard.board_screen_recording_is_unavailable_on_this_device"),
          );
        }
        screen.onended = () => {
          if (this.recorder && this.recorder.state !== "inactive") {
            this.recorder.stop();
          }
        };
        output = new MediaStream([screen]);
        media.getAudioTracks().forEach((track) => output.addTrack(track));
        this.streams.push(output);
      }
      this.previewStream =
        mode === "camera"
          ? cameraStream
          : mode === "audio"
          ? undefined
          : output;
      this.cameraStream = mode === "combined" ? cameraStream : undefined;
      const createRecorder = async (
        stream: MediaStream,
        audio: boolean,
        inset = false,
      ) => {
        const formats = audio
          ? ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"]
          : ["video/mp4", "video/webm;codecs=vp8,opus", "video/webm"];
        const supported = [...formats.slice(1), formats[0]].find((mime) =>
          MediaRecorder.isTypeSupported(mime),
        );
        const recorder = new MediaRecorder(stream, {
          ...(supported && { mimeType: supported }),
          audioBitsPerSecond: 64000,
          ...(!audio && {
            videoBitsPerSecond: inset ? 480000 : 1800000,
          }),
        });
        const sink = await openRecordingSink(() => recorder.mimeType);
        sinks.push(sink);
        let writes = Promise.resolve();
        let queued = 0;
        let failure: unknown;
        let resolve: (value: RecordingTrack) => void;
        let reject: (reason: unknown) => void;
        const stopped = new Promise<RecordingTrack>((done, error) => {
          resolve = done;
          reject = error;
        });
        // Attach handling before starting either track.
        void stopped.catch(() => {});
        recorder.ondataavailable = ({ data }) => {
          if (!data.size || failure) {
            return;
          }
          queued += data.size;
          if (queued > 8 * 1024 * 1024) {
            failure = new Error(
              t("fcboard.recording_failed_check_storage_and_permissions"),
            );
            if (recorder.state !== "inactive") {
              recorder.stop();
            }
            return;
          }
          writes = writes
            .then(() => sink.append(data))
            .catch((error) => {
              failure = error;
              if (recorder.state !== "inactive") {
                recorder.stop();
              }
            })
            .finally(() => {
              queued -= data.size;
            });
        };
        recorder.onstop = () => {
          void writes
            .then(async () => {
              if (failure) {
                throw failure;
              }
              const blob = await sink.finish();
              if (!blob.size) {
                throw new Error(
                  t("fcboard.the_recording_is_empty_please_try_again"),
                );
              }
              resolve(blob);
            })
            .catch(reject)
            .finally(() => sink.close().catch(() => {}));
        };
        recorder.onerror = () => {
          failure = new Error(
            t("fcboard.recording_failed_check_storage_and_permissions"),
          );
          if (recorder.state !== "inactive") {
            recorder.stop();
          } else {
            void writes.finally(() => sink.close().catch(() => {}));
            reject(failure);
          }
        };
        return { recorder, stopped };
      };
      const primary = await createRecorder(output, mode === "audio");
      const camera =
        this.cameraStream &&
        (await createRecorder(this.cameraStream, false, true));
      this.recorder = primary.recorder;
      this.cameraRecorder = camera?.recorder;
      const result = async () => {
        const blob = await primary.stopped;
        this.stopCamera();
        const cameraBlob = await camera?.stopped;
        return { blob, ...(cameraBlob && { cameraBlob }) };
      };
      this.stopPromise = result().finally(() => {
        this.stopCamera();
        this.release();
        onStopped();
      });
      void this.stopPromise.catch(() => {});
      void camera?.stopped.catch(() => {
        if (
          this.recorder === primary.recorder &&
          primary.recorder.state !== "inactive"
        ) {
          primary.recorder.stop();
        }
      });
      this.started = Date.now();
      this.pausedAt = undefined;
      this.pausedMs = 0;
      this.recorder.start(1000);
      this.cameraRecorder?.start(1000);
    } catch (error) {
      this.dispose();
      await Promise.allSettled(sinks.map((sink) => sink.close()));
      throw error;
    }
  }

  async stop() {
    if (this.native) {
      return this.native.stop();
    }
    if (!this.recorder || !this.stopPromise) {
      throw new Error(t("fcboard.no_active_recording"));
    }
    let thumbnail: string | undefined;
    const source = this.frame;
    const width = source?.videoWidth;
    const height = source?.videoHeight;
    if (source && width && height) {
      const poster = document.createElement("canvas");
      poster.width = 144;
      poster.height = Math.max(1, Math.round((144 * height) / width));
      const context = poster.getContext("2d");
      if (context) {
        try {
          context.drawImage(source, 0, 0, poster.width, poster.height);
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
    this.stopCamera();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const media = await Promise.race([
        this.stopPromise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            this.release();
            reject(
              new Error(
                t("fcboard.recording_failed_check_storage_and_permissions"),
              ),
            );
          }, 30000);
        }),
      ]);
      return {
        ...media,
        duration,
        ...(thumbnail && { thumbnail }),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private stopCamera() {
    if (this.cameraRecorder && this.cameraRecorder.state !== "inactive") {
      this.cameraRecorder.stop();
    }
  }

  dispose() {
    if (this.native) {
      this.native.dispose();
      return;
    }
    this.stopCamera();
    if (this.recorder && this.recorder.state !== "inactive") {
      this.recorder.stop();
    }
    this.release();
  }
  pause(): void | Promise<void> {
    if (this.native) {
      return this.native.pause();
    }
    if (!this.recorder || this.recorder.state !== "recording") {
      throw new Error(t("fcboard.no_active_recording"));
    }
    this.recorder.pause();
    if (this.cameraRecorder?.state === "recording") {
      this.cameraRecorder.pause();
    }
    this.pausedAt = Date.now();
  }
  resume(): void | Promise<void> {
    if (this.native) {
      return this.native.resume();
    }
    if (!this.recorder || this.recorder.state !== "paused") {
      throw new Error(t("fcboard.no_active_recording"));
    }
    this.recorder.resume();
    if (this.cameraRecorder?.state === "paused") {
      this.cameraRecorder.resume();
    }
    this.pausedMs += Date.now() - this.pausedAt!;
    this.pausedAt = undefined;
  }
  private release() {
    this.microphone = undefined;
    this.previewStream = undefined;
    this.frame = undefined;
    this.cameraStream = undefined;
    this.cameraRecorder = undefined;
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
