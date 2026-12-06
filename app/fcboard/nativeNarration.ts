import { Capacitor, registerPlugin } from "@capacitor/core";

/** Audio is synthesized by the Android system TTS engine; the existing narrator owns playback. */
export const SystemTts = registerPlugin<{
  synthesize(options: {
    id: string;
    text: string;
    language?: string;
    engine?: string;
  }): Promise<{ path: string }>;
  cancel(options: { id: string }): Promise<void>;
  listEngines(): Promise<{ engines: { id: string; label: string }[] }>;
}>("FcboardSystemTts");

export const systemSpeechEngines = async () => {
  if (Capacitor.getPlatform() === "android") {
    return (await SystemTts.listEngines()).engines;
  }
  return (window.speechSynthesis?.getVoices?.() ?? []).map((voice) => ({
    id: voice.voiceURI,
    label: voice.name,
  }));
};

export const selectedNarrationEngine = (
  engines: Awaited<ReturnType<typeof systemSpeechEngines>>,
  preferred: string,
) => engines.find(({ id }) => id === preferred)?.id ?? engines[0]?.id ?? "";

/** Bound per-request inference/memory and retain every character for caption offsets. */
export const narrationChunks = (text: string) => {
  const result: string[] = [];
  let rest = text;
  while (rest.length) {
    const prefix = Array.from(rest).slice(0, 80).join("");
    const boundary = Array.from(
      prefix.matchAll(/[。！？.!?，,；;\n]\s*|\s+/gu),
    ).at(-1);
    const length =
      rest.length > prefix.length && boundary && boundary.index! > 20
        ? boundary.index! + boundary[0].length
        : prefix.length;
    result.push(rest.slice(0, length));
    rest = rest.slice(length);
  }
  return result;
};
