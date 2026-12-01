import { Capacitor, registerPlugin } from "@capacitor/core";
import { t } from "@fcboard/fcboard/i18n";

import { startPCMSpeech } from "./localSpeech";

import { currentSettings } from "./settings";

import type { LocalSpeechHandle } from "./localSpeech";

import type { PluginListenerHandle } from "@capacitor/core";

type Event = Record<string, unknown>;
const engine = registerPlugin<{
  addListener(
    name: "event",
    receive: (value: { session: string; event: Event }) => void,
  ): Promise<PluginListenerHandle>;
  start(options: {
    session: string;
    key: string;
    configuration: Event;
  }): Promise<{ session: string }>;
  send(options: { session: string; event: Event }): Promise<void>;
  stop(options: { session: string }): Promise<void>;
  interruptAudio(options: { session: string }): Promise<void>;
}>("FcboardDuplexSpeech");

export type SpeechReply = {
  update(text: string): void;
  finish(text: string): Promise<void>;
  cancel(): void;
};
type Transcript = (text: string, final: boolean) => void;
export type DuplexSpeechHandle = {
  listen(
    transcript: Transcript,
    failure: (message: string) => void,
  ): Promise<LocalSpeechHandle>;
  reply(signal?: AbortSignal): SpeechReply;
  speak(text: string, signal?: AbortSignal): Promise<void>;
  busy(): boolean;
  interrupt(): Promise<void>;
  cancel(): Promise<void>;
};

/** A single Seeduplex socket carries user audio, ASR, dialogue and verified task speech. */
export const startDuplexSpeech = async (options: {
  caption: (text: string) => void;
  state: (state: "listening" | "thinking" | "speaking") => void;
  idle?: () => void;
  error: (message: string) => void;
  signal?: AbortSignal;
}): Promise<DuplexSpeechHandle> => {
  options.signal?.throwIfAborted();
  if (!Capacitor.isNativePlatform()) {
    throw new Error(
      t("fcboard.use_the_android_app_for_direct_doubao_cloud_speech"),
    );
  }
  const key = currentSettings().speechKey.trim();
  if (!key) {
    throw new Error(
      t("fcboard.enter_your_doubao_speech_api_key_in_voice_settings"),
    );
  }
  let session = "";
  let input:
    | {
        transcript: Transcript;
        failure: (message: string) => void;
        active: boolean;
        lastFinal: string;
        partial: string;
        finals: Set<string>;
      }
    | undefined;
  let capture: LocalSpeechHandle | undefined;
  let closed = false;
  let ready = false;
  let opening: Promise<void> | undefined;
  let configurationKey = "";
  let sequence = Promise.resolve();
  let epoch = 0;
  let inputOrder = 0;
  let latestReply = 0;
  let replyActive = false;
  let playing = false;
  let caption = "";
  let captionTimer: ReturnType<typeof setTimeout> | undefined;
  let interrupting: Promise<void> | undefined;
  let cancelled: ((confirmed: boolean) => void) | undefined;
  const busy = () => replyActive || playing || !!interrupting;
  const send = (event: Event) =>
    engine.send({
      session,
      event: { ...event, event_id: crypto.randomUUID() },
    });
  const showCaption = (text: string, final = false) => {
    caption = text;
    if (final) {
      clearTimeout(captionTimer);
      captionTimer = undefined;
      options.caption(caption);
    } else if (!captionTimer) {
      captionTimer = setTimeout(() => {
        captionTimer = undefined;
        if (!closed) {
          options.caption(caption);
        }
      }, 120);
    }
  };
  const ensure = (): Promise<void> => {
    if (closed) {
      return Promise.reject(new DOMException("Speech closed", "AbortError"));
    }
    const settings = currentSettings();
    const desired = JSON.stringify([
      settings.speechKey,
      settings.speechVoice,
      settings.speechSpeed,
    ]);
    if (ready && desired === configurationKey) {
      return Promise.resolve();
    }
    if (ready) {
      ready = false;
    }
    if (opening) {
      return opening;
    }
    opening = (async () => {
      let failure: unknown;
      for (let attempt = 0; attempt < 3 && !closed; attempt++) {
        if (session) {
          await engine.stop({ session }).catch(() => {});
        }
        session = crypto.randomUUID();
        try {
          await engine.start({
            session,
            key: settings.speechKey.trim(),
            configuration: {
              type: "session.create",
              session: {
                model: "1.2.6.1",
                instructions:
                  "Converse naturally in the user’s language. Answer ordinary conversation immediately. A separate agent receives the same final transcript and exclusively operates and observes the whiteboard. For requests involving the board, a tool, or background work, briefly acknowledge if helpful and leave the answer or completion report to its verified replacement speech. Never claim an action occurred or describe unseen content.",
                audio: {
                  input: { format: { type: "pcm", rate: 16000 } },
                  output: {
                    format: { type: "pcm_s16le", rate: 24000 },
                    voice:
                      currentSettings().speechVoice.trim() ||
                      "zh_female_vv_uranus_bigtts",
                    speed: Math.max(
                      -50,
                      Math.min(100, currentSettings().speechSpeed || 0),
                    ),
                  },
                },
                tools: [],
              },
            },
          });
          if (closed) {
            await engine.stop({ session });
            return;
          }
          if (!input) {
            await send({ type: "input_audio_mute.commit" });
          }
          ready = true;
          configurationKey = desired;
          return;
        } catch (error) {
          failure = error;
          if (
            /HTTP\s*(401|403)|InvalidSpeaker|permission/i.test(String(error))
          ) {
            break;
          }
          if (!closed && attempt < 2) {
            await new Promise((resolve) =>
              setTimeout(resolve, 250 * 2 ** attempt),
            );
          }
        }
      }
      throw failure || new Error("Speech connection unavailable");
    })().finally(() => {
      opening = undefined;
    });
    return opening;
  };
  const listener = await engine.addListener(
    "event",
    ({ session: id, event }) => {
      if (closed || id !== session) {
        return;
      }
      const type = event.type;
      if (input) {
        if (type === "conversation.item.input_audio_transcription.started") {
          input.active = true;
          input.partial = "";
          input.transcript("", false);
        } else if (
          type === "conversation.item.input_audio_transcription.delta" &&
          typeof event.delta === "string"
        ) {
          input.active = true;
          input.partial += event.delta;
          input.transcript(input.partial, false);
        } else if (
          type === "conversation.item.input_audio_transcription.completed"
        ) {
          const wasActive = input.active;
          input.active = false;
          const text =
            typeof event.transcript === "string" && event.transcript.trim()
              ? event.transcript
              : input.partial;
          input.partial = "";
          const id =
            typeof event.item_id === "string" ? event.item_id : event.event_id;
          if (
            text.trim() &&
            (wasActive ||
              text.trim() !== input.lastFinal ||
              typeof event.item_id === "string") &&
            !(typeof id === "string" && input.finals.has(id))
          ) {
            input.lastFinal = text.trim();
            if (typeof id === "string") {
              input.finals.add(id);
              if (input.finals.size > 64) {
                input.finals.delete(input.finals.values().next().value!);
              }
            }
            input.transcript(text.trim(), true);
          }
          options.idle?.();
        } else if (
          type === "conversation.item.input_audio_transcription.failed"
        ) {
          input.partial = "";
          input.active = false;
          options.idle?.();
        }
        if (
          !interrupting &&
          !replyActive &&
          (type === "response.output_text.delta" ||
            type === "response.output_audio.started")
        ) {
          replyActive = true;
          caption = "";
        }
      }
      if (type === "response.canceled") {
        replyActive = false;
        clearTimeout(captionTimer);
        cancelled?.(true);
      }
      if (type === "audio.playing") {
        playing = !!event.playing;
        options.state(playing ? "speaking" : "listening");
      }
      if (type === "response.done") {
        replyActive = false;
      }
      if (
        (type === "audio.playing" ||
          type === "response.done" ||
          type === "response.canceled") &&
        !busy()
      ) {
        options.idle?.();
      }
      // Service text follows actual synthesis segments, rather than raw agent token updates.
      if (
        !interrupting &&
        replyActive &&
        type === "response.output_text.delta" &&
        typeof (event.delta || event.text) === "string"
      ) {
        showCaption(caption + (event.delta || event.text));
      }
      if (
        !interrupting &&
        replyActive &&
        type === "response.output_text.done" &&
        typeof event.text === "string"
      ) {
        showCaption(event.text, true);
      }
      if (type === "error" || type === "session.closed") {
        if (input) {
          input.partial = "";
          input.active = false;
        }
        const reconnect = ready;
        ready = false;
        epoch++;
        replyActive = false;
        playing = false;
        cancelled?.(false);
        options.idle?.();
        if (reconnect) {
          options.state("listening");
          void ensure().catch((error) => {
            if (!closed) {
              const message =
                error instanceof Error ? error.message : String(error);
              if (input) {
                input.failure(message);
                void capture?.cancel().catch(() => {});
              } else {
                options.error(message);
              }
            }
          });
        }
      }
    },
  );
  const stopReply = async () => {
    if (interrupting) {
      return interrupting;
    }
    epoch++;
    clearTimeout(captionTimer);
    captionTimer = undefined;
    caption = "";
    if (!ready || closed || (!replyActive && !playing)) {
      return;
    }
    const cancelResponse = replyActive;
    replyActive = false;
    playing = false;
    interrupting = (async () => {
      await engine.interruptAudio({ session });
      if (!cancelResponse || !ready || closed) {
        return;
      }
      const acknowledgement = new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 1200);
        cancelled = (confirmed) => {
          clearTimeout(timer);
          resolve(confirmed);
        };
      });
      await send({ type: "response.cancel" });
      if (!(await acknowledgement) && !closed) {
        // An unacknowledged reply can still emit old audio on this socket.
        ready = false;
        await ensure();
      }
    })().finally(() => {
      cancelled?.(false);
      cancelled = undefined;
      interrupting = undefined;
      options.idle?.();
    });
    return interrupting;
  };
  const interrupt = () => {
    latestReply = inputOrder + 1;
    return stopReply();
  };
  const reply = (signal?: AbortSignal): SpeechReply => {
    const order = ++inputOrder;
    let version: number | undefined;
    let text = "";
    let abandoned = false;
    let committed = false;
    let failure: unknown;
    const current = () =>
      !closed && !abandoned && !signal?.aborted && order >= latestReply;
    const enqueue = (run: () => Promise<void>) => {
      const next = sequence.then(async () => {
        if (current()) {
          await run();
        }
      });
      sequence = next.catch(() => {});
      return next;
    };
    const update = (value: string) => {
      if (!current() || committed || !value || value === text) {
        return;
      }
      const previous = text;
      text = value;
      const delta = value.startsWith(previous)
        ? value.slice(previous.length)
        : value;
      void enqueue(async () => {
        await ensure();
        if (!current()) {
          return;
        }
        const restart =
          version === undefined ||
          version !== epoch ||
          !value.startsWith(previous);
        if (restart) {
          await stopReply();
          if (!current()) {
            return;
          }
          latestReply = order;
          version = epoch;
          caption = "";
        }
        if (version !== epoch || !current()) {
          return;
        }
        replyActive = true;
        await send({
          type: "speech_text_buffer.replacement.append",
          text: restart ? value : delta,
        });
      }).catch((error) => {
        failure = error;
        if (current()) {
          options.error(error instanceof Error ? error.message : String(error));
        }
      });
    };
    const abort = () => {
      abandoned = true;
      if (version === epoch) {
        void stopReply().catch(() => {});
      }
    };
    signal?.addEventListener("abort", abort, { once: true });
    return {
      update,
      finish: async (value) => {
        update(value);
        committed = true;
        try {
          await enqueue(async () => {
            if (failure) {
              throw failure;
            }
            if (version === epoch && text) {
              await send({
                type: "speech_text_buffer.replacement.commit",
                text,
              });
            }
          });
        } finally {
          signal?.removeEventListener("abort", abort);
        }
      },
      cancel: () => {
        signal?.removeEventListener("abort", abort);
        abort();
      },
    };
  };
  const listen = async (
    transcript: Transcript,
    failure: (message: string) => void,
  ) => {
    if (input || closed) {
      throw new Error("Speech input unavailable");
    }
    const owner = {
      transcript,
      failure,
      active: false,
      lastFinal: "",
      partial: "",
      finals: new Set<string>(),
    };
    input = owner;
    const mute = async () => {
      if (input === owner) {
        input = undefined;
        capture = undefined;
        if (ready && !closed) {
          await send({ type: "input_audio_mute.commit" });
        }
      }
      return { lines: [] };
    };
    try {
      const handle = await startPCMSpeech(
        {
          start: async () => {
            await ensure();
            if (closed || input !== owner) {
              throw new DOMException("Speech closed", "AbortError");
            }
            await send({ type: "input_audio_unmute.commit" });
            return { session };
          },
          push: async ({ pcm }) => {
            if (input === owner && ready && !closed) {
              await send({ type: "input_audio_buffer.append", audio: pcm });
            }
            return { lines: [] };
          },
          stop: mute,
        },
        () => {},
        failure,
        undefined,
        true,
        undefined,
        undefined,
        { blockDuration: 0.02 },
      );
      if (closed || input !== owner) {
        await handle.cancel();
        throw new DOMException("Speech closed", "AbortError");
      }
      capture = handle;
      await handle.ready;
      return handle;
    } catch (error) {
      const active = input === owner ? capture : undefined;
      await active?.cancel().catch(() => {});
      await mute().catch(() => {});
      throw error;
    }
  };
  const cancel = async () => {
    if (closed) {
      return;
    }
    closed = true;
    ready = false;
    epoch++;
    clearTimeout(captionTimer);
    cancelled?.(false);
    cancelled = undefined;
    options.signal?.removeEventListener("abort", onAbort);
    await capture?.cancel().catch(() => {});
    input = undefined;
    await engine.stop({ session }).catch(() => {});
    await opening?.catch(() => {});
    await listener.remove();
  };
  const onAbort = () => {
    void cancel();
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await ensure();
    options.signal?.throwIfAborted();
  } catch (error) {
    await cancel();
    throw error;
  }
  return {
    listen,
    reply,
    speak: (text, signal) => reply(signal).finish(text),
    busy: () => busy() || !!input?.active,
    interrupt,
    cancel,
  };
};
