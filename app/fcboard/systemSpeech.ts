import { registerPlugin } from "@capacitor/core";
import { t } from "@fcboard/fcboard/i18n";

const provider = registerPlugin<{
  available(): Promise<{ available: boolean }>;
  requestPermissions(): Promise<{ speechRecognition: string }>;
  start(): Promise<{ matches: string[] }>;
  stop(): Promise<void>;
}>("FcboardSystemSpeech");

export const assertAndroidSpeechAvailable = async () => {
  const state = await provider.available().catch(() => ({ available: false }));
  if (!state.available) {
    throw new Error(t("fcboard.install_system_speech"));
  }
};

export const startAndroidSpeech = async (
  onText: (text: string) => void,
  onError: (message: string) => void,
  continuous: boolean,
): Promise<() => void> => {
  await assertAndroidSpeechAvailable();
  if ((await provider.requestPermissions()).speechRecognition !== "granted") {
    throw new Error(
      t("fcboard.allow_microphone_and_speech_recognition_access"),
    );
  }
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (!stopped) {
      stopped = true;
      clearTimeout(timer);
      void provider.stop().catch(() => {});
    }
  };
  const listen = () => {
    if (stopped) {
      return;
    }
    void provider
      .start()
      .then(({ matches }) => {
        if (stopped) {
          return;
        }
        const text = matches?.[0]?.trim();
        if (text) {
          onText(text);
        } else if (!continuous) {
          onError(t("fcboard.no_speech_recognized_please_try_again"));
        }
        if (continuous && !stopped) {
          timer = setTimeout(listen, 300);
        }
      })
      .catch((error: { code?: string; message?: string }) => {
        if (stopped) {
          return;
        }
        if (error?.code === "speech-6" || error?.code === "speech-7") {
          if (continuous) {
            timer = setTimeout(listen, 300);
          } else {
            onError(t("fcboard.no_speech_recognized_please_try_again"));
          }
          return;
        }
        stop();
        if (error?.code === "permission" || error?.code === "speech-9") {
          onError(t("fcboard.allow_microphone_and_speech_recognition_access"));
        } else if (error?.code === "cancelled") {
          onError(t("fcboard.speech_recognition_ended_start_listening_again"));
        } else {
          onError(
            t("fcboard.speech_recognition_failed_error", {
              error: error?.message || error?.code || String(error),
            }),
          );
        }
      });
  };
  listen();
  return stop;
};
