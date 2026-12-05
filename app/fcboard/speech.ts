import { t, getLanguage } from "@fcboard/fcboard/i18n";
import { Capacitor } from "@capacitor/core";

import { startAndroidSpeech } from "./systemSpeech";

import { currentSettings, validateEndpoint } from "./settings";
import { isStoredRecordingTrack, recordingBridge } from "./recordingBridge";

import type { RecordingTrack } from "./recordingBridge";

export type TranscriptLine = { time: number; text: string; speaker?: string };

export const transcriptText = ({ text, speaker }: TranscriptLine) =>
  speaker ? `[${speaker}] ${text}` : text;
type WebSpeech = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult:
    | ((event: {
        resultIndex: number;
        results: {
          length: number;
          [key: number]: {
            isFinal: boolean;
            [key: number]: { transcript: string };
          };
        };
      }) => void)
    | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
};

export const startSystemSpeech = async (
  onText: (text: string) => void,
  onError: (message: string) => void,
  continuous = false,
): Promise<() => void> => {
  const language = getLanguage().code;
  if (Capacitor.isNativePlatform()) {
    return startAndroidSpeech(onText, onError, continuous);
  }
  const constructors = window as Window & {
    SpeechRecognition?: new () => WebSpeech;
    webkitSpeechRecognition?: new () => WebSpeech;
  };
  const Constructor =
    constructors.SpeechRecognition || constructors.webkitSpeechRecognition;
  if (!Constructor) {
    throw new Error(
      t(
        "fcboard.system_speech_recognition_is_unavailable_use_a_custom_transcription_service_in_settings",
      ),
    );
  }
  const speech = new Constructor();
  let stopped = false;
  let received = false;
  speech.lang = language;
  speech.continuous = continuous;
  speech.interimResults = false;
  speech.onresult = (event) => {
    for (let i = event.resultIndex; i < event.results.length; i++) {
      if (event.results[i].isFinal) {
        received = true;
        onText(event.results[i][0].transcript);
      }
    }
  };
  speech.onerror = ({ error }) => {
    if (error !== "aborted" && error !== "no-speech") {
      stopped = true;
      onError(t("fcboard.speech_recognition_failed_error", { error }));
    }
  };
  speech.onend = () => {
    if (continuous && !stopped) {
      try {
        speech.start();
      } catch {
        onError(t("fcboard.speech_recognition_ended_start_listening_again"));
      }
    } else if (!stopped && !received) {
      onError(t("fcboard.no_speech_recognized_please_try_again"));
    }
  };
  speech.start();
  return () => {
    stopped = true;
    speech.stop();
  };
};

export const transcribe = async (
  track: RecordingTrack,
  duration?: number,
): Promise<TranscriptLine[]> => {
  const settings = currentSettings();
  if (settings.speech === "local") {
    if (duration && duration > 1800) {
      throw new Error(
        t(
          "fcboard.for_recordings_over_30_minutes_use_the_live_transcript_or_a_custom_transcription_service",
        ),
      );
    }
    const { transcribeLocalRecording } = await import("./localSpeech");
    if (!isStoredRecordingTrack(track)) {
      return transcribeLocalRecording(track);
    }
    const { uri } = await recordingBridge.storedUri({
      storedId: track.storedId,
      size: track.size,
      mime: track.type,
    });
    const input = await fetch(Capacitor.convertFileSrc(uri));
    if (!input.ok) {
      throw new Error(
        t("fcboard.recording_failed_check_storage_and_permissions"),
      );
    }
    return transcribeLocalRecording(await input.blob());
  }
  if (!settings.speechEndpoint) {
    throw new Error(
      t("fcboard.configure_a_compatible_audio_transcription_endpoint"),
    );
  }
  const endpoint = validateEndpoint(settings.speechEndpoint);
  const response = await (async () => {
    if (isStoredRecordingTrack(track)) {
      const reply = await recordingBridge.transcribeStored({
        storedId: track.storedId,
        size: track.size,
        mime: track.type,
        endpoint,
        key: settings.speechKey,
        model: settings.speechModel,
      });
      return { status: reply.status, data: JSON.parse(reply.data) };
    }
    const form = new FormData();
    form.append(
      "file",
      track,
      track.type.includes("mp4") ? "recording.mp4" : "recording.webm",
    );
    form.append("model", settings.speechModel);
    form.append("response_format", "verbose_json");
    const reply = await fetch(endpoint, {
      method: "POST",
      headers: settings.speechKey
        ? { Authorization: `Bearer ${settings.speechKey}` }
        : {},
      body: form,
      signal: AbortSignal.timeout(180000),
    });
    return { status: reply.status, data: await reply.json() };
  })();
  const { status, data } = response;
  if (status < 200 || status >= 300) {
    throw new Error(
      data?.error?.message ||
        t("fcboard.transcription_failed_status", { status }),
    );
  }
  if (Array.isArray(data.segments) && data.segments.length) {
    const lines: TranscriptLine[] = data.segments
      .filter(
        (line: { text?: unknown; start?: unknown }) =>
          typeof line.text === "string" &&
          typeof line.start === "number" &&
          Number.isFinite(line.start) &&
          line.start >= 0,
      )
      .map((line: { start: number; text: string; speaker?: unknown }) => {
        const speaker =
          typeof line.speaker === "string" || typeof line.speaker === "number"
            ? String(line.speaker).trim()
            : "";
        return {
          time: line.start,
          text: line.text,
          ...(speaker && speaker.length <= 80 && !/[\]\r\n]/.test(speaker)
            ? { speaker }
            : {}),
        };
      });
    if (lines.length) {
      return lines;
    }
  }
  if (typeof data.text === "string" && data.text.trim()) {
    return [{ time: 0, text: data.text }];
  }
  throw new Error(
    t("fcboard.the_transcription_service_returned_no_valid_transcript"),
  );
};
