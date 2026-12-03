import { Capacitor, registerPlugin } from "@capacitor/core";
import { t } from "@fcboard/fcboard/i18n";

import { startPCMSpeech } from "./localSpeech";

import { speechExtension } from "./speechContext";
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
  finish(text: string, waitForPlayback?: boolean): Promise<void>;
  cancel(): void;
};
export type BrainReply = SpeechReply & {
  callId: string;
  acknowledge(text: string): void;
};
type Transcript = (text: string, final: boolean, brain?: BrainReply) => void;
export type DuplexSpeechHandle = {
  listen(
    transcript: Transcript,
    failure: (message: string) => void,
  ): Promise<LocalSpeechHandle>;
  reply(signal?: AbortSignal): SpeechReply;
  speak(
    text: string,
    signal?: AbortSignal,
    waitForPlayback?: boolean,
  ): Promise<void>;
  busy(): boolean;
  interrupt(): Promise<void>;
  cancel(): Promise<void>;
};

/** A single Seeduplex socket carries user audio, ASR, dialogue and verified task speech. */
export const startDuplexSpeech = async (options: {
  caption: (text: string) => void;
  state: (state: "listening" | "thinking" | "speaking") => void;
  idle?: () => void;
  userStarted?: () => void;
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
  let pendingQuestion: { text: string; itemId?: string } | undefined;
  let routeTimer: ReturnType<typeof setTimeout> | undefined;
  const routedCalls = new Set<string>();
  const clearQuestion = () => {
    pendingQuestion = undefined;
    clearTimeout(routeTimer);
  };
  let capture: LocalSpeechHandle | undefined;
  let closed = false;
  let ready = false;
  let localActivity = false;
  let userHasFloor = false;
  const userStarted = () => {
    if (!userHasFloor) {
      clearQuestion();
      userHasFloor = true;
      options.userStarted?.();
    }
  };
  let opening: Promise<void> | undefined;
  let configurationKey = "";
  let sequence = Promise.resolve();
  let epoch = 0;
  let inputOrder = 0;
  let latestReply = 0;
  let replyActive = false;
  let playing = false;
  const playbackListeners = new Set<() => void>();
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
              extension: speechExtension(),
              session: {
                model: "1.2.6.1",
                instructions:
                  "For every spoken user turn, immediately call route_to_brain exactly once with the verbatim transcript. Never speak or answer before its tool result. The whiteboard agent alone observes and operates the board. Read its returned words verbatim in their original language. An empty result needs no speech. Never infer additional details or call the tool again for a result.",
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
                tools: [
                  {
                    type: "function",
                    name: "route_to_brain",
                    description:
                      "Forward every user utterance verbatim to the whiteboard agent.",
                    parameters: {
                      type: "object",
                      properties: { user_text: { type: "string" } },
                      required: ["user_text"],
                      additionalProperties: false,
                    },
                  },
                ],
              },
            },
          });
          if (closed) {
            await engine.stop({ session });
            return;
          }
          await send({
            type: input
              ? "input_audio_unmute.commit"
              : "input_audio_mute.commit",
          });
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
      if (input && type === "audio.local_activity") {
        localActivity = event.speaking === true;
        if (localActivity) {
          userStarted();
        } else {
          if (!input.active) {
            userHasFloor = false;
          }
          options.idle?.();
        }
      }
      if (input) {
        if (
          type === "input_audio_buffer.speech_started" ||
          type === "conversation.item.input_audio_transcription.started"
        ) {
          userStarted();
          if (!input.active) {
            input.active = true;
            input.partial = "";
            input.transcript("", false);
          }
        } else if (
          type === "conversation.item.input_audio_transcription.delta" &&
          typeof event.delta === "string"
        ) {
          userStarted();
          input.active = true;
          input.partial = event.delta;
          input.transcript(input.partial, false);
        } else if (
          type === "conversation.item.input_audio_transcription.completed"
        ) {
          const wasActive = input.active;
          input.active = false;
          const text =
            [event.transcript, event.text, event.content].find(
              (value): value is string =>
                typeof value === "string" && !!value.trim(),
            ) || input.partial;
          const lastPartial = input.partial;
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
            userStarted();
            input.lastFinal = text.trim();
            if (typeof id === "string") {
              input.finals.add(id);
            }
            pendingQuestion = {
              text: text.trim(),
              itemId:
                typeof event.item_id === "string" ? event.item_id : undefined,
            };
            // Claim the same pending turn if the service omits its routing call.
            // A late call then has no pending question to dispatch a second time.
            const question = pendingQuestion;
            routeTimer = setTimeout(() => {
              if (pendingQuestion !== question || !input) {
                return;
              }
              clearQuestion();
              input.transcript(question.text, true);
            }, 1200);
            if (text.trim() !== lastPartial.trim()) {
              input.transcript(text.trim(), false);
            }
          }
          userHasFloor = false;
          options.idle?.();
        } else if (
          type === "conversation.item.input_audio_transcription.failed"
        ) {
          input.partial = "";
          input.active = false;
          userHasFloor = false;
          options.idle?.();
        }
      }
      if (
        input &&
        type === "response.function_call_arguments.done" &&
        pendingQuestion
      ) {
        const calls = Array.isArray(event.items) ? event.items : [event];
        const call = calls.find((item) => item?.name === "route_to_brain");
        if (
          call &&
          typeof call.call_id === "string" &&
          !routedCalls.has(call.call_id)
        ) {
          let args;
          try {
            args =
              typeof call.arguments === "string"
                ? JSON.parse(call.arguments)
                : call.arguments;
          } catch {
            return;
          }
          if (typeof args?.user_text !== "string" || !args.user_text.trim()) {
            return;
          }
          if (
            event.question_id &&
            pendingQuestion.itemId &&
            event.question_id !== pendingQuestion.itemId
          ) {
            return;
          }
          const normalized = (value: string) =>
            value
              .normalize("NFKC")
              .toLowerCase()
              .replace(/[\p{P}\s]/gu, "");
          if (
            !event.question_id &&
            normalized(args.user_text) !== normalized(pendingQuestion.text)
          ) {
            return;
          }
          const question = pendingQuestion;
          clearQuestion();
          routedCalls.add(call.call_id);

          input.transcript(
            question.text,
            true,
            brainReply(call.call_id, question.itemId),
          );
        }
      }
      if (type === "response.canceled") {
        if (!interrupting) {
          epoch++;
          latestReply = inputOrder + 1;
          playbackListeners.forEach((check) => check());
        }
        replyActive = false;
        clearTimeout(captionTimer);
        cancelled?.(true);
      }
      if (type === "audio.playing") {
        playing = !!event.playing;
        options.state(playing ? "speaking" : "listening");
      }
      if (type === "response.output_audio.done") {
        replyActive = false;
      }
      if (
        type === "audio.playing" ||
        type === "response.output_audio.done" ||
        type === "response.canceled"
      ) {
        playbackListeners.forEach((check) => check());
        if (!busy()) {
          options.idle?.();
        }
      }
      if (type === "error" || type === "session.closed") {
        if (input) {
          input.partial = "";
          input.active = false;
        }
        localActivity = false;
        userHasFloor = false;
        clearQuestion();
        const reconnect = ready;
        ready = false;
        epoch++;
        playbackListeners.forEach((check) => check());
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
    playbackListeners.forEach((check) => check());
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
  const waitForPlaybackEnd = (current: () => boolean, synthesisOnly = false) =>
    new Promise<void>((resolve, reject) => {
      const check = () => {
        const interrupted = !current();
        if (!interrupted && (synthesisOnly ? replyActive : busy())) {
          return;
        }
        clearTimeout(timer);
        playbackListeners.delete(check);
        if (interrupted) {
          reject(new DOMException("Speech interrupted", "AbortError"));
        } else {
          resolve();
        }
      };
      const timer = setTimeout(() => {
        playbackListeners.delete(check);
        reject(new Error("Speech playback timed out"));
      }, 60000);
      playbackListeners.add(check);
      check();
    });
  const reply = (signal?: AbortSignal): SpeechReply => {
    const order = ++inputOrder;
    let version: number | undefined;
    let text = "";
    let abandoned = false;
    let committed = false;
    let submitted = "";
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
    const submit = (value: string, final: boolean) => {
      if (!current() || committed || !value || (!final && value === text)) {
        return;
      }
      text = value;
      void enqueue(async () => {
        if (failure) {
          return;
        }
        await ensure();
        if (!current()) {
          return;
        }
        if (version !== epoch || !value.startsWith(submitted)) {
          await stopReply();
          if (!current()) {
            return;
          }
          latestReply = order;
          version = epoch;
          submitted = "";
        }
        const delta = value.slice(submitted.length);
        try {
          if (delta) {
            replyActive = true;
            await send({ type: "speech_text_buffer.append", text: delta });
            submitted = value;
          }
          if (current() && version === epoch) {
            showCaption(value, final);
            if (final) {
              await send({ type: "speech_text_buffer.commit", text: "" });
            }
          }
        } catch (error) {
          replyActive = false;
          throw error;
        }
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
      update: (value) => submit(value, false),
      finish: async (value, waitForPlayback = false) => {
        submit(value, true);
        committed = true;
        try {
          await enqueue(async () => {
            if (failure) {
              throw failure;
            }
          });
          if (waitForPlayback && value) {
            await waitForPlaybackEnd(() => current() && version === epoch);
          }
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
  // Wait for the first synthesized segment before appending to this question.
  // Replacing it earlier truncates PCM that has not reached the speaker queue.
  const brainReply = (callId: string, questionId?: string): BrainReply => {
    const origin = session;
    const turn = ++inputOrder;
    const turnEpoch = epoch;
    let ended = false;
    let abandoned = false;
    let returned = false;
    let prefix = "";
    let text = "";
    let sent = "";
    let continuation = Promise.resolve();
    let first: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const current = () =>
      !closed &&
      !abandoned &&
      session === origin &&
      epoch === turnEpoch &&
      turn >= latestReply;
    const speakFirst = (words: string, answer: boolean) => {
      if (returned || !current()) {
        return;
      }
      returned = true;
      clearTimeout(timer);
      prefix = answer ? words : "";
      latestReply = turn;
      replyActive = !!words;
      first = send({
        type: "conversation.item.create",
        question_id: questionId,
        items: [
          {
            call_id: callId,
            role: "tool",
            content: [{ type: "input_text", text: words }],
          },
        ],
      }).then(() => (words ? waitForPlaybackEnd(current, true) : undefined));
      void first.catch((error) => {
        if (current()) {
          replyActive = false;
          options.error(error instanceof Error ? error.message : String(error));
        }
      });
    };
    const append = (value: string) => {
      continuation = continuation.then(async () => {
        await first;
        if (!current()) {
          return;
        }
        const rest = value.startsWith(prefix)
          ? value.slice(prefix.length)
          : value;
        if (!rest.startsWith(sent) || rest.length === sent.length) {
          return;
        }
        replyActive = true;
        await send({
          type: "speech_text_buffer.replacement.append",
          text: rest.slice(sent.length),
          question_id: questionId,
        });
        sent = rest;
      });
      void continuation.catch(() => {});
    };
    const update = (value: string) => {
      if (!current() || ended) {
        return;
      }
      text = value;
      if (!text) {
        clearTimeout(timer);
        timer = undefined;
        return;
      }
      showCaption(text);
      if (returned) {
        append(value);
      } else if (/[。！？!?\n]|\.(?:\s|$)/u.test(text)) {
        speakFirst(text, true);
      } else {
        timer ??= setTimeout(() => speakFirst(text, true), 250);
      }
    };
    return {
      callId,
      update,
      acknowledge(words) {
        if (!text && !ended) {
          speakFirst(words, false);
        }
      },
      async finish(value) {
        if (ended || !current()) {
          return;
        }
        ended = true;
        clearTimeout(timer);
        if (!returned) {
          speakFirst(value, true);
        }
        if (value) {
          showCaption(value, true);
        }
        await first;
        if (!current()) {
          throw new DOMException("Speech interrupted", "AbortError");
        }
        append(value);
        await continuation;
        if (sent && current()) {
          await send({
            type: "speech_text_buffer.replacement.commit",
            text: "",
          });
        }
        if (value || returned) {
          await waitForPlaybackEnd(current);
        }
      },
      cancel() {
        abandoned = true;
        clearTimeout(timer);

        if (returned && epoch === turnEpoch && latestReply === turn) {
          void stopReply().catch(() => {});
        }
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
        clearQuestion();
        localActivity = false;
        userHasFloor = false;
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
    clearQuestion();
    ready = false;
    epoch++;
    playbackListeners.forEach((check) => check());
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
    speak: (text, signal, waitForPlayback) =>
      reply(signal).finish(text, waitForPlayback),
    busy: () => busy() || !!pendingQuestion || localActivity || !!input?.active,
    interrupt,
    cancel,
  };
};
