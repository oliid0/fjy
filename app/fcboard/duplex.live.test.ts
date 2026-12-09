import { readFile } from "node:fs/promises";

import { setTimeout as wait } from "node:timers/promises";

import WebSocket from "ws";
import { it } from "vitest";

import { startDuplexSpeech } from "./duplexSpeech";
import { defaults, saveSettings } from "./settings";

const host = vi.hoisted(() => ({
  engine: {
    addListener: vi.fn(),
    start: vi.fn(),
    send: vi.fn(),
    stop: vi.fn(),
    interruptAudio: vi.fn(),
    startMicrophone: vi.fn(),
    stopMicrophone: vi.fn(),
  },
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => "android", isNativePlatform: () => true },
  registerPlugin: () => host.engine,
}));

/** Optional provider smoke test with a short spoken 16 kHz mono PCM fixture. */
it.runIf(
  process.env.FCBOARD_LIVE === "1" &&
    !!process.env.voice_key &&
    !!process.env.FCBOARD_LIVE_DIALOGUE_PCM,
)(
  "LIVE: delivers spoken PCM and receives the model’s own voice in one Seeduplex session",
  async () => {
    const fixture = await readFile(process.env.FCBOARD_LIVE_DIALOGUE_PCM!);
    expect(fixture.length).toBeGreaterThan(0);
    expect(fixture.length % 2).toBe(0);
    const audioInput = Buffer.concat([fixture, Buffer.alloc(2 * 16000 * 2)]);
    const capture = new AbortController();
    saveSettings({ ...defaults, speechKey: process.env.voice_key! }, false);
    let receive!: (value: {
      session: string;
      event: Record<string, unknown>;
    }) => void;
    let socket: WebSocket | undefined;
    let bytes = 0;
    const receivedTypes = new Set<string>();
    let audio!: () => void;
    let fail!: (error: Error) => void;
    const heard = new Promise<void>((resolve, reject) => {
      audio = resolve;
      fail = reject;
    });
    void heard.catch(() => {});
    host.engine.addListener.mockImplementation(async (_name, callback) => {
      receive = callback;
      return { remove: async () => {} };
    });
    host.engine.start.mockImplementation(
      ({ session, key, configuration }) =>
        new Promise((resolve, reject) => {
          socket = new WebSocket(
            "wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue",
            { headers: { "X-Api-Key": key } },
          );
          socket.on("open", () => socket!.send(JSON.stringify(configuration)));
          socket.on("error", reject);
          socket.on("message", (data) => {
            const event = JSON.parse(data.toString());
            receivedTypes.add(event.type);
            receive({ session, event });
            if (event.type === "session.created") {
              resolve({ session });
            }
            if (event.type === "response.output_audio.delta") {
              bytes += Buffer.from(event.audio || event.delta, "base64").length;
              audio();
            }
            if (event.type === "error") {
              const error = new Error(
                String(
                  event.error?.message ||
                    event.message ||
                    "Speech provider error",
                ),
              );
              reject(error);
              fail(error);
            }
          });
          socket.on("close", (code) => {
            if (!bytes) {
              fail(
                new Error(
                  `Speech socket closed (${code}), events: ${[
                    ...receivedTypes,
                  ].join(", ")}`,
                ),
              );
            }
          });
        }),
    );
    host.engine.send.mockImplementation(async ({ event }) => {
      socket!.send(JSON.stringify(event));
    });
    host.engine.startMicrophone.mockImplementation(async () => {
      void (async () => {
        for (
          let offset = 0;
          offset < audioInput.length && !capture.signal.aborted;
          offset += 640
        ) {
          socket!.send(
            JSON.stringify({
              type: "input_audio_buffer.append",
              audio: audioInput
                .subarray(offset, offset + 640)
                .toString("base64"),
            }),
          );
          await wait(20);
        }
      })().catch(fail);
    });
    host.engine.stopMicrophone.mockImplementation(async () => capture.abort());
    host.engine.interruptAudio.mockResolvedValue(undefined);
    host.engine.stop.mockImplementation(async () => {
      socket?.close();
    });
    const timer = setTimeout(
      () =>
        fail(
          new Error(
            `Speech output timed out, events: ${[...receivedTypes].join(", ")}`,
          ),
        ),
      45000,
    );
    const handle = await startDuplexSpeech({
      caption: () => {},
      state: () => {},
      error: (message) => fail(new Error(message)),
    });
    try {
      await handle.listen(
        () => {},
        (message) => fail(new Error(message)),
      );
      await heard;
      expect(
        receivedTypes.has(
          "conversation.item.input_audio_transcription.completed",
        ),
      ).toBe(true);
      expect(bytes).toBeGreaterThan(0);
    } finally {
      clearTimeout(timer);
      capture.abort();
      await handle.cancel();
    }
  },
  60000,
);
