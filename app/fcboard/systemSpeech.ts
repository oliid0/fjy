import { registerPlugin } from "@capacitor/core";
import { t } from "@fcboard/fcboard/i18n";

const provider = registerPlugin<{
  available(): Promise<{ available: boolean }>;
  requestPermissions(): Promise<{ speechRecognition: string }>;
  start(): Promise<{ matches: string[] }>;
  stop(): Promise<void>;
}>("FcboardSystemSpeech");

export const startAndroidSpeech = async (
  onText: (text: string) => void,
  onError: (message: string) => void,
  continuous: boolean,
): Promise<() => void> => {
  let stopped = false;
  let received = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let offline:
    | Awaited<ReturnType<typeof import("./localSpeech")["startLocalSpeech"]>>
    | undefined;
  let fallingBack = false;
  const deliver = (text: string) => {
    if (stopped || (!continuous && received) || !text.trim()) {
      return;
    }
    received = true;
    onText(text);
  };
  const fallback = async () => {
    if (stopped || fallingBack) {
      return;
    }
    fallingBack = true;
    const { startLocalSpeech } = await import("./localSpeech");
    if (stopped) {
      return;
    }
    offline = await startLocalSpeech(
      (line) => {
        deliver(line.text);
        if (!continuous && received) {
          void offline?.stop().catch(() => {});
        }
      },
      (message) => {
        if (!stopped) {
          onError(message);
        }
      },
    );
    if (stopped) {
      await offline.cancel();
    } else if (!continuous && received) {
      await offline.stop();
    }
  };
  const report = (failure: unknown) => {
    if (!stopped) {
      onError(failure instanceof Error ? failure.message : String(failure));
    }
  };
  const stop = () => {
    if (stopped) {
      return;
    }
    stopped = true;
    clearTimeout(timer);
    void provider.stop().catch(() => {});
    void offline?.cancel().catch(() => {});
  };
  let available = false;
  try {
    available = (await provider.available()).available;
  } catch {
    /* Missing/broken provider. */
  }
  if (!available) {
    await fallback();
    return stop;
  }
  if ((await provider.requestPermissions()).speechRecognition !== "granted") {
    throw new Error(
      t("fcboard.allow_microphone_and_speech_recognition_access"),
    );
  }
  const listen = () => {
    if (stopped) {
      return;
    }
    void provider
      .start()
      .then(async ({ matches }) => {
        if (stopped) {
          return;
        }
        const text = matches?.[0]?.trim();
        if (text) {
          deliver(text);
        } else if (!continuous) {
          await provider.stop();
          await fallback();
        }
        if (continuous && !stopped) {
          timer = setTimeout(listen, 300);
        }
      })
      .catch(async (error: { code?: string }) => {
        if (stopped) {
          return;
        }
        if (error?.code === "cancelled") {
          stopped = true;
          onError(t("fcboard.speech_recognition_ended_start_listening_again"));
          return;
        }
        // A quiet interval is normal during continuous transcription, not a provider failure.
        if (error?.code === "speech-6" || error?.code === "speech-7") {
          if (continuous) {
            timer = setTimeout(listen, 300);
          } else {
            try {
              await provider.stop();
              await fallback();
            } catch (failure) {
              report(failure);
            }
          }
          return;
        }
        if (error?.code === "permission" || error?.code === "speech-9") {
          onError(t("fcboard.allow_microphone_and_speech_recognition_access"));
          return;
        }
        try {
          await provider.stop();
          await fallback();
        } catch (failure) {
          report(failure);
        }
      });
  };
  listen();
  return stop;
};
