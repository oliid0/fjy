import { t } from "@fcboard/fcboard/i18n";
import { Capacitor, registerPlugin } from "@capacitor/core";

import type { PluginListenerHandle } from "@capacitor/core";
import type { RecordingPCMSource } from "./nativeRecording";
import type { RecordingSpeakerMatcher } from "./recordingSpeakers";
import type { TranscriptLine } from "./speech";

const engine = registerPlugin<{
  prepare(): Promise<void>;
  releaseIdle(): Promise<void>;
  start(options?: { separateSpeakers: boolean }): Promise<{ session: string }>;
  startMicrophone(options: { id: string }): Promise<void>;
  stopMicrophone(options: { id: string }): Promise<void>;
  addListener(
    event: "localMicrophone",
    listener: (value: {
      id: string;
      pcm?: string;
      rate?: number;
      error?: string;
    }) => void,
  ): Promise<PluginListenerHandle>;
  push(options: {
    session: string;
    pcm: string;
    sampleRate: number;
  }): Promise<{ lines: TranscriptLine[] }>;
  stop(options: {
    session: string;
    discard?: boolean;
    pause?: boolean;
  }): Promise<{ lines: TranscriptLine[] }>;
}>("FcboardLocalSpeech");

let preparation: Promise<void> | undefined;
export const prepareLocalSpeech = () => {
  if (!preparation) {
    const pending = engine.prepare().finally(() => {
      if (preparation === pending) {
        preparation = undefined;
      }
    });
    preparation = pending;
  }
  return preparation;
};

export const releaseIdleLocalSpeech = () => {
  preparation = undefined;
  return engine.releaseIdle();
};

export type LocalSpeechHandle = {
  stop(paused?: boolean): Promise<void>;
  cancel(): Promise<void>;
  readonly ready?: Promise<void>;
  readonly stream?: MediaStream;
};

export const encodePCM = (samples: Float32Array) => {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(
      i * 2,
      Math.round(sample * (sample < 0 ? 32768 : 32767)),
      true,
    );
  }
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
};

export type PCMSpeechTransport = {
  start(): Promise<{ session: string }>;
  push(options: { session: string; pcm: string; sampleRate: number }): Promise<{
    lines: TranscriptLine[];
    activity?: boolean;
    interim?: TranscriptLine | null;
  }>;
  stop(options: {
    session: string;
    discard?: boolean;
    pause?: boolean;
  }): Promise<{ lines: TranscriptLine[] }>;
};

export type SpeechInput = MediaStream | RecordingPCMSource;

/** Shared capture keeps streaming ASR and recording on the same microphone. */
export const startPCMSpeech = async (
  transport: PCMSpeechTransport,
  onLine: (line: TranscriptLine) => void,
  onError: (message: string) => void,
  stream?: SpeechInput,
  cloud = false,
  onActivity?: () => void,
  onInterim?: (line: TranscriptLine | null) => void,
  capture?: { blockDuration?: 0.02 | 0.1 | 0.5; pcmPrefix?: readonly string[] },
): Promise<LocalSpeechHandle> => {
  if (!Capacitor.isNativePlatform()) {
    throw new Error(
      t(
        "fcboard.offline_chinese_recognition_requires_android_in_a_browser_choose_system_or_custom_speech_in",
      ),
    );
  }
  const nativePCM = stream && "listenPCM" in stream ? stream : undefined;
  const browserStream = stream && "listenPCM" in stream ? undefined : stream;
  if (!nativePCM && !window.AudioContext) {
    throw new Error(
      t(
        "fcboard.this_webview_cannot_capture_offline_speech_update_android_system_webview",
      ),
    );
  }
  // Resume in the initiating click, before model loading can consume activation.
  // Capture at the device's working rate; both capture backends resample cloud
  // frames to 16 kHz, as in the official duplex demo.
  const context = nativePCM ? undefined : new AudioContext();
  const resumed = context?.resume() ?? Promise.resolve();
  void resumed.catch(() => {});
  let session: string | undefined;
  let media = browserStream;
  let detachPCM: (() => void) | undefined;
  try {
    if (!nativePCM) {
      media ||= await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    }
  } catch (error) {
    if (!browserStream) {
      media?.getTracks().forEach((track) => track.stop());
    }
    await context?.close().catch(() => {});
    throw error;
  }
  let source: MediaStreamAudioSourceNode | undefined;
  let node: AudioWorkletNode | ScriptProcessorNode | undefined;
  let flushCapture: (() => void) | undefined;
  let fallbackTimeout: ReturnType<typeof setTimeout> | undefined;
  let receivedAudio = false;
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  void ready.catch(() => {});
  let cancelled = false;
  let ended = false;
  let tail:
    | { chunks: Float32Array[]; samples: number; rate: number }
    | undefined;
  const opening = (async () => {
    session = (await transport.start()).session;
  })();
  // Buffer capture while the recognizer prepares its first session.
  let pending = opening.catch(() => {});
  let flushDone: (() => void) | undefined;
  let finishPromise: Promise<void> | undefined;
  let cleanupPromise: Promise<void> | undefined;
  let captureTimeout: ReturnType<typeof setTimeout> | undefined;
  const deliver = (lines: TranscriptLine[]) => {
    if (!cancelled) {
      lines.forEach(onLine);
    }
  };
  const cleanup = () =>
    (cleanupPromise ||= (async () => {
      clearTimeout(captureTimeout);
      clearTimeout(fallbackTimeout);
      detachPCM?.();
      source?.disconnect();
      node?.disconnect();
      if (node && "port" in node) {
        node.port.onmessage = null;
        node.onprocessorerror = null;
      } else if (node) {
        node.onaudioprocess = null;
      }
      if (!browserStream) {
        media?.getTracks().forEach((track) => track.stop());
      }
      await context?.close().catch(() => {});
    })());
  const finish = (discard: boolean, paused = false): Promise<void> => {
    cancelled ||= discard;
    clearTimeout(captureTimeout);
    if (cancelled) {
      rejectReady(new DOMException("Audio capture cancelled", "AbortError"));
      ended = true;
      flushDone?.();
      // Native inference may still be pending; release microphone capture now.
      void cleanup().catch(() => {});
    }
    if (finishPromise) {
      return finishPromise;
    }
    finishPromise = (async () => {
      source?.disconnect();
      if (node && !cancelled) {
        await new Promise<void>((resolve) => {
          const timeout = setTimeout(resolve, 1000);
          flushDone = () => {
            clearTimeout(timeout);
            resolve();
          };
          flushCapture?.();
        });
      }
      ended = true;
      await pending;
      try {
        if (!session) {
          return;
        }
        deliver(
          (
            await transport.stop({
              session,
              ...(cloud || cancelled ? { discard: cancelled } : {}),
              ...(!cloud && paused ? { pause: true } : {}),
            })
          ).lines,
        );
      } finally {
        await cleanup();
      }
    })();
    return finishPromise;
  };
  const watchCapture = () => {
    clearTimeout(captureTimeout);
    captureTimeout = setTimeout(() => {
      const message = t(
        "fcboard.the_microphone_did_not_provide_audio_check_permissions_and_the_input_device_then_start_again",
      );
      rejectReady(new Error(message));
      onError(message);
      void finish(true).catch(() => {});
    }, 12000);
  };
  const push = async (pcm: string, sampleRate: number) => {
    if (cancelled || !session) {
      return;
    }
    const response = await transport.push({ session, pcm, sampleRate });
    deliver(response.lines);
    if (!cancelled && response.interim !== undefined) {
      onInterim?.(response.interim);
    }
    if (!cancelled && response.activity) {
      onActivity?.();
    }
  };
  const failed = (error: unknown) => {
    if (!cancelled) {
      onError(error instanceof Error ? error.message : String(error));
      void finish(true).catch(() => {});
    }
  };
  if (capture?.pcmPrefix?.length) {
    const prefix = capture.pcmPrefix;
    pending = pending
      .then(async () => {
        for (const frame of prefix) {
          await push(frame, 16000);
        }
      })
      .catch(failed);
  }
  try {
    if (nativePCM) {
      let queuedCharacters = 0;
      detachPCM = nativePCM.listenPCM((pcm, rate) => {
        if (ended || cancelled) {
          return;
        }
        resolveReady();
        watchCapture();
        // Keep stalled inference recoverable without losing the saved audio.
        if (queuedCharacters + pcm.length > 512000) {
          failed(new Error(t("fcboard.recordingLiveSpeechSlow")));
          return;
        }
        queuedCharacters += pcm.length;
        pending = pending
          .then(() => push(pcm, rate))
          .catch(failed)
          .finally(() => {
            queuedCharacters -= pcm.length;
          });
      });
      await opening;
      watchCapture();
      return {
        ready,
        stop: (paused) => finish(false, paused),
        cancel: () => finish(true),
      };
    }
    if (!context || !media) {
      throw new Error(t("fcboard.no_active_recording"));
    }
    source = context.createMediaStreamSource(media);
    const receive = (data: {
      pcm?: Float32Array;
      sampleRate: number;
      flushed?: boolean;
    }) => {
      if (data.flushed) {
        flushDone?.();
        return;
      }
      if (ended || cancelled || !data.pcm?.length) {
        return;
      }
      receivedAudio = true;
      clearTimeout(fallbackTimeout);
      resolveReady();
      watchCapture();
      const rate = data.sampleRate;
      if (
        tail &&
        tail.rate === rate &&
        tail.samples + data.pcm.length <= rate
      ) {
        tail.chunks.push(data.pcm);
        tail.samples += data.pcm.length;
        return;
      }
      const batch = { chunks: [data.pcm], samples: data.pcm.length, rate };
      tail = batch;
      pending = pending
        .then(async () => {
          if (tail === batch) {
            tail = undefined;
          }
          const samples = new Float32Array(batch.samples);
          let offset = 0;
          for (const chunk of batch.chunks) {
            samples.set(chunk, offset);
            offset += chunk.length;
          }
          await push(encodePCM(samples), rate);
        })
        .catch(failed);
    };
    const fallback = () => {
      if (ended || cancelled || (node && "onaudioprocess" in node)) {
        return;
      }
      source!.disconnect();
      node?.disconnect();
      if (node && "port" in node) {
        node.port.onmessage = null;
        node.onprocessorerror = null;
      }
      // The supplied official duplex demo uses ScriptProcessor capture. Keep it
      // as a working fallback when this WebView cannot run its AudioWorklet.
      const processor = context.createScriptProcessor(4096, 1, 1);
      node = processor;
      const rate = cloud ? 16000 : context.sampleRate;
      const size = Math.round(
        rate * (capture?.blockDuration ?? (cloud ? 0.1 : 0.5)),
      );
      let samples = new Float32Array(size);
      let offset = 0;
      let phase = 0;
      let sum = 0;
      let count = 0;
      const flush = () => {
        if (offset) {
          receive({ pcm: samples.slice(0, offset), sampleRate: rate });
        }
        offset = 0;
      };
      processor.onaudioprocess = ({ inputBuffer }) => {
        const input = inputBuffer.getChannelData(0);
        for (const value of input) {
          sum += value;
          count++;
          phase += rate;
          if (phase >= context.sampleRate) {
            const value = sum / count;
            while (phase >= context.sampleRate) {
              samples[offset++] = value;
              phase -= context.sampleRate;
              if (offset === size) {
                flush();
                samples = new Float32Array(size);
              }
            }
            sum = 0;
            count = 0;
          }
        }
      };
      flushCapture = () => {
        flush();
        flushDone?.();
      };
      source!.connect(processor);
      processor.connect(context.destination);
    };
    const useFallback = () => {
      try {
        fallback();
      } catch (error) {
        rejectReady(error instanceof Error ? error : new Error(String(error)));
        onError(error instanceof Error ? error.message : String(error));
        void finish(true).catch(() => {});
      }
    };
    try {
      if (!context.audioWorklet || !window.AudioWorkletNode) {
        throw new Error("AudioWorklet unavailable");
      }
      await context.audioWorklet.addModule(
        `${import.meta.env.BASE_URL}fc-pcm-worklet.js`,
      );
      const worklet = new AudioWorkletNode(context, "fcboard-pcm", {
        processorOptions: {
          blockDuration: capture?.blockDuration ?? (cloud ? 0.1 : 0.5),
          ...(cloud ? { targetSampleRate: 16000 } : {}),
        },
      });
      node = worklet;
      worklet.port.onmessage = ({ data }) => receive(data);
      worklet.onprocessorerror = useFallback;
      flushCapture = () => worklet.port.postMessage("flush");
      source.connect(worklet);
      worklet.connect(context.destination);
      fallbackTimeout = setTimeout(() => {
        if (!receivedAudio) {
          useFallback();
        }
      }, 1500);
    } catch {
      fallback();
    }
    watchCapture();
    let resumeTimeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        resumed,
        new Promise<never>((_, reject) => {
          resumeTimeout = setTimeout(
            () =>
              reject(
                new Error(
                  t(
                    "fcboard.audio_capture_did_not_start_click_the_voice_button_to_try_again",
                  ),
                ),
              ),
            8000,
          );
        }),
      ]);
    } finally {
      clearTimeout(resumeTimeout);
    }
    await opening;
    return {
      ready,
      stop: (paused) => finish(false, paused),
      cancel: () => finish(true),
      get stream() {
        return media;
      },
    };
  } catch (error) {
    ended = cancelled = true;
    await cleanup();
    await opening.catch(() => {});
    if (session) {
      await transport.stop({ session }).catch(() => {});
    }
    throw error;
  }
};

const recordingSpeakerLine = (
  {
    speakerEmbedding,
    ...line
  }: TranscriptLine & { speakerEmbedding?: unknown },
  identify?: RecordingSpeakerMatcher,
): TranscriptLine => {
  const speaker = identify?.(speakerEmbedding);
  return speaker ? { ...line, speaker } : line;
};

export const startLocalSpeech = async (
  onLine: (line: TranscriptLine) => void,
  onError: (message: string) => void,
  stream?: SpeechInput,
  onActivity?: () => void,
  onInterim?: (line: TranscriptLine | null) => void,
  identifySpeaker?: RecordingSpeakerMatcher,
  pcmPrefix?: readonly string[],
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  const transport = identifySpeaker
    ? {
        start: () => engine.start({ separateSpeakers: true }),
        push: engine.push,
        stop: engine.stop,
      }
    : engine;
  const start = (input?: SpeechInput) =>
    startPCMSpeech(
      transport,
      (line) => onLine(recordingSpeakerLine(line, identifySpeaker)),
      onError,
      input,
      false,
      onActivity,
      onInterim,
      { pcmPrefix },
    );
  if (stream || Capacitor.getPlatform() !== "android") {
    return start(stream);
  }
  const id = crypto.randomUUID();
  let receive: ((pcm: string, rate: number) => void) | undefined;
  let cancelled = false;
  let release: Promise<unknown> | undefined;
  let handle: LocalSpeechHandle | undefined;
  const listener = await engine.addListener("localMicrophone", (event) => {
    if (event.id !== id || cancelled) {
      return;
    }
    if (event.error) {
      onError(event.error);
      void handle?.cancel().catch(() => {});
      void close();
    } else if (event.pcm && event.rate) {
      receive?.(event.pcm, event.rate);
    }
  });
  const close = () => {
    if (!release) {
      cancelled = true;
      receive = undefined;
      signal?.removeEventListener("abort", abort);
      release = Promise.allSettled([
        listener.remove(),
        engine.stopMicrophone({ id }),
      ]);
    }
    return release;
  };
  const abort = () => {
    void close();
    void handle?.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    handle = await start({
      listenPCM(callback) {
        receive = callback;
        return () => void close();
      },
    });
    signal?.throwIfAborted();
    await engine.startMicrophone({ id });
    if (cancelled) {
      // The Android permission callback can finish after this session ended.
      await engine.stopMicrophone({ id }).catch(() => {});
      throw signal?.reason ?? new Error("Offline microphone stopped");
    }
    const active = handle;
    return {
      ready: active.ready,
      async stop(paused?: boolean) {
        try {
          await active.stop(paused);
        } finally {
          await close();
        }
      },
      async cancel() {
        try {
          await active.cancel();
        } finally {
          await close();
        }
      },
    };
  } catch (error) {
    await close();
    await handle?.cancel().catch(() => {});
    throw error;
  }
};
