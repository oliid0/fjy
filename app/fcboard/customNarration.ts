import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { t } from "@fcboard/fcboard/i18n";

import { validateEndpoint } from "./settings";

import type { Settings } from "./settings";

export const customNarrationConfig = (settings: Settings) => {
  const model = settings.narrationModel.trim();
  const voice = settings.narrationVoice.trim();
  if (!settings.narrationEndpoint.trim() || !model || !voice) {
    throw new Error(t("fcboard.configure_custom_narration"));
  }
  const endpoint = validateEndpoint(settings.narrationEndpoint);
  if (!/\/audio\/speech\/?$/.test(new URL(endpoint).pathname)) {
    throw new Error(t("fcboard.configure_custom_narration"));
  }
  return { endpoint, model, voice, key: settings.narrationKey.trim() };
};

/** The standard speech endpoint returns WAV, including IndexTTS-compatible servers. */
export const synthesizeCustomNarration = async (
  text: string,
  config: ReturnType<typeof customNarrationConfig>,
  signal: AbortSignal,
) => {
  signal.throwIfAborted();
  const headers = {
    "Content-Type": "application/json",
    ...(config.key && { Authorization: `Bearer ${config.key}` }),
  };
  const data = {
    model: config.model,
    voice: config.voice,
    input: text,
    response_format: "wav",
  };
  const invalid = () =>
    new Error(t("fcboard.the_voice_service_returned_invalid_audio"));
  const statusError = (status: number) =>
    new Error(t("fcboard.voice_playback_request_failed_status", { status }));
  let bytes: ArrayBuffer;
  if (Capacitor.isNativePlatform()) {
    const response = await CapacitorHttp.post({
      url: config.endpoint,
      headers,
      data,
      responseType: "arraybuffer",
      disableRedirects: true,
      connectTimeout: 12000,
      readTimeout: 60000,
    });
    signal.throwIfAborted();
    if (response.status < 200 || response.status >= 300) {
      throw statusError(response.status);
    }
    if (
      typeof response.data !== "string" ||
      response.data.length > 24_000_000
    ) {
      throw invalid();
    }
    // Android CapacitorHttp uses Base64.DEFAULT, which folds binary output across lines.
    const encoded = response.data.replace(/\s/g, "");
    if (!/^UklGR[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4) {
      throw invalid();
    }
    const decoded = atob(encoded);
    bytes = Uint8Array.from(decoded, (byte) => byte.charCodeAt(0)).buffer;
  } else {
    const response = await fetch(config.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(data),
      signal,
      redirect: "error",
    });
    if (!response.ok) {
      throw statusError(response.status);
    }
    bytes = await response.arrayBuffer();
  }
  signal.throwIfAborted();
  const header = new TextDecoder().decode(bytes.slice(0, 12));
  if (
    bytes.byteLength <= 44 ||
    bytes.byteLength > 16 * 1024 * 1024 ||
    !header.startsWith("RIFF") ||
    !header.endsWith("WAVE")
  ) {
    throw invalid();
  }
  return new Blob([bytes], { type: "audio/wav" });
};
