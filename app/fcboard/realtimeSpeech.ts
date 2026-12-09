import { Capacitor } from "@capacitor/core";
import { t } from "@fcboard/fcboard/i18n";

import { recognitionPattern } from "./recognitionVocabulary";

import { startCloudSpeech } from "./cloudSpeech";
import { startLocalSpeech } from "./localSpeech";
import { currentSettings } from "./settings";
import { startSystemSpeech } from "./speech";

import type { LocalSpeechHandle, SpeechInput } from "./localSpeech";
import type { RecordingSpeakerMatcher } from "./recordingSpeakers";
import type { TranscriptLine } from "./speech";

/** Recording and dictation use the selected transcription engine. */
export const startRealtimeSpeech = async (
  onLine: (line: TranscriptLine) => void,
  onError: (message: string) => void,
  stream?: SpeechInput,
  onActivity?: () => void,
  onInterim?: (line: TranscriptLine | null) => void,
  onNotice?: (message: string) => void,
  separateSpeakers = false,
  identifyLocalSpeaker?: RecordingSpeakerMatcher,
): Promise<LocalSpeechHandle> => {
  type Attempt = {
    cloud: boolean;
    opening: Promise<LocalSpeechHandle>;
    recovery?: Promise<void>;
    connectedAt?: number;
  };
  const started = Date.now();
  let current: Attempt;
  let closed = false;
  let cancelled = false;
  let finished = false;
  let finishing: Promise<void> | undefined;
  let latestTime = 0;
  let reconnects = 0;
  let transition: Promise<void>;
  const report = (error: unknown) => {
    if (!closed) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };
  const recover = (attempt: Attempt, error: unknown): Promise<void> => {
    if (attempt.recovery) {
      return attempt.recovery;
    }
    if (closed || current !== attempt) {
      return Promise.resolve();
    }
    if (!attempt.cloud) {
      attempt.recovery = Promise.resolve();
      report(error);
      return attempt.recovery;
    }
    onInterim?.(null);
    onNotice?.(error instanceof Error ? error.message : String(error));
    attempt.recovery = (async () => {
      const handle = await attempt.opening.catch(() => undefined);
      await handle?.cancel().catch(() => {});
      if (!closed) {
        // Retry transient interruptions; successful speech resets the consecutive failure count.
        if (
          attempt.connectedAt !== undefined &&
          Date.now() - attempt.connectedAt >= 10000
        ) {
          reconnects = 0;
        }
        const retryCloud =
          reconnects++ < 3 &&
          !recognitionPattern("realtimeSpeech_0").test(
            error instanceof Error ? error.message : String(error),
          );
        if (!retryCloud) {
          throw error;
        }
        try {
          await open(true);
        } catch (failure) {
          await recover(current, failure);
        }
      }
    })();
    transition = attempt.recovery;
    return attempt.recovery;
  };
  const open = (cloud: boolean) => {
    const offset = (Date.now() - started) / 1000;
    const attempt = { cloud } as Attempt;
    current = attempt;
    const deliver = (line: TranscriptLine) => {
      if (!cancelled && !finished && current === attempt && !attempt.recovery) {
        reconnects = 0;
        const time = offset + line.time;
        latestTime = Math.max(latestTime, time);
        onLine({ ...line, time: separateSpeakers ? time : latestTime });
      }
    };
    const fail = (message: string) => {
      void recover(attempt, new Error(message)).catch(report);
    };
    const activity = () => {
      if (!closed && current === attempt && !attempt.recovery) {
        onActivity?.();
      }
    };
    attempt.opening = Promise.resolve().then(async () => {
      // The browser's system mode uses its speech API.
      if (
        !cloud &&
        currentSettings().transcription !== "local" &&
        !Capacitor.isNativePlatform()
      ) {
        const stop = await startSystemSpeech(
          (text) => {
            deliver({ time: (Date.now() - started) / 1000 - offset, text });
            activity();
          },
          fail,
          true,
        );
        return { stop: async () => stop(), cancel: async () => stop() };
      }
      const interim = (line: TranscriptLine | null) => {
        if (!closed && current === attempt && !attempt.recovery) {
          onInterim?.(
            line
              ? { ...line, time: Math.max(latestTime, offset + line.time) }
              : null,
          );
        }
      };
      return cloud
        ? startCloudSpeech(
            deliver,
            fail,
            stream,
            activity,
            interim,
            separateSpeakers,
          )
        : startLocalSpeech(
            deliver,
            fail,
            stream,
            activity,
            interim,
            identifyLocalSpeaker,
          );
    });
    return attempt.opening.then(async (handle) => {
      await handle.ready;
      attempt.connectedAt = Date.now();
    });
  };
  const settings = currentSettings();
  const cloud = settings.transcription === "cloud";
  if (cloud && !settings.speechKey.trim()) {
    throw new Error(
      t("fcboard.enter_your_doubao_speech_api_key_in_voice_settings"),
    );
  }
  if (cloud && navigator.onLine === false) {
    throw new Error(t("fcboard.search_offline"));
  }
  transition = open(cloud);
  try {
    await transition;
  } catch (error) {
    if (!cloud) {
      throw error;
    }
    await recover(current!, error);
  }
  // A provider may report a connection failure before its start promise resolves.
  await transition;
  const finish = (discard: boolean, paused = false) => {
    cancelled ||= discard;
    closed = true;
    onInterim?.(null);
    return (finishing ||= (async () => {
      await transition.catch(() => {});
      if (current.cloud && current.recovery) {
        finished = true;
        return;
      }
      const handle = await current.opening.catch(() => undefined);
      try {
        if (cancelled) {
          await handle?.cancel();
        } else if (paused) {
          await handle?.stop(true);
        } else {
          await handle?.stop();
        }
      } finally {
        finished = true;
      }
    })());
  };
  return {
    stop: (paused) => finish(false, paused),
    cancel: () => finish(true),
  };
};
