import { t } from "@fcboard/fcboard/i18n";
import { Capacitor } from "@capacitor/core";

import { Classroom } from "./native";
export const BRAND = {
  name: "Fcboard",
  company: "Education",
  website: "http://www.fcjyboard.com/",
};

export type Settings = {
  endpoint: string;
  model: string;
  modelSource?: "manual";
  ocrModel: string;
  imageModel: string;
  mathRecognition: "local" | "cloud";
  inkLanguage: "auto" | import("./languagePacks").HandwritingPack["tag"];
  translationProvider: "local" | "cloud";
  apiKey: string;
  imageGenerationVersion?: number;
  speech: "cloud" | "local" | "system" | "custom";
  transcription: Settings["speech"];
  voiceCaptions: boolean;
  realtimeModel: "seeduplex" | "seed-realtime";
  speechResource: string;
  speechEndpoint: string;
  speechKey: string;
  speechVoice: string;
  speechSpeed: number;
  speechModel: string;
  speechLanguage: string;
  narrationEnabled: boolean;
  narrationProvider: "system" | "custom";
  narrationEngine: string;
  narrationEndpoint: string;
  narrationModel: string;
  narrationVoice: string;
  narrationKey: string;
  autoMath: boolean;
  answerStyle: "match" | "handwritten" | "text";
};

export const visionModel = (settings: Settings) =>
  settings.ocrModel.trim() || settings.model.trim();

export const defaults: Settings = {
  endpoint: "https://ark.cn-beijing.volces.com/api/v3/responses",
  model: "doubao-seed-2-1-lite-260915",
  ocrModel: "",
  imageModel: "doubao-seedream-5-5-261028",
  mathRecognition: "local",
  inkLanguage: "auto",
  translationProvider: "local",
  apiKey: "",
  speech: "system",
  transcription: "system",
  voiceCaptions: true,
  realtimeModel: "seeduplex",
  speechResource: "volc.seedasr.sauc.duration",
  speechEndpoint: "",
  speechKey: "",
  speechVoice: "zh_female_vv_uranus_bigtts",
  speechSpeed: 0,
  speechModel: "whisper-1",
  speechLanguage: "auto",
  narrationEnabled: false,
  narrationProvider: "system",
  narrationEngine: "",
  narrationEndpoint: "",
  narrationModel: "",
  narrationVoice: "",
  narrationKey: "",
  autoMath: false,
  answerStyle: "match",
};

const migrateResponseEndpoint = (value: string) =>
  value
    .trim()
    .replace(/\/chat\/completions\/?(?=\?|$)/, "/responses")
    .replace(/\/responses\/(?=\?|$)/, "/responses");

/** Text and vision models use one Responses protocol, including custom gateways. */
export const responsesEndpoint = (value: string) =>
  migrateResponseEndpoint(validateEndpoint(value));

let modelDefault: "local" | "cloud" = "cloud";
let limited: boolean | undefined;
export const constrainedAndroid = () =>
  Capacitor.getPlatform?.() === "android" && limited !== false;
let requestModelDefaults: Promise<void> | undefined;
export const loadAndroidModelDefaults = () => {
  if (Capacitor.getPlatform?.() !== "android") {
    return Promise.resolve();
  }
  return (requestModelDefaults ||= Promise.resolve()
    .then(() => Classroom.modelDefaults())
    .then(({ local, constrained }) => {
      limited = constrained ?? !local;
      modelDefault = local && !limited ? "local" : "cloud";
      window.dispatchEvent(new Event(SETTINGS_CHANGED));
    })
    .catch(() => {
      requestModelDefaults = undefined;
    }));
};

export const loadSettings = (): Settings => {
  const androidDefaults =
    Capacitor.getPlatform?.() === "android"
      ? {
          speech: modelDefault,
          transcription: modelDefault,
          translationProvider: modelDefault,
        }
      : defaults;
  try {
    const saved = JSON.parse(localStorage.getItem("fcboard-settings") || "{}");
    const preferences = Object.fromEntries(
      Object.keys(defaults)
        .filter((key) => Object.hasOwn(saved, key))
        .map((key) => [key, saved[key]]),
    );
    const model = typeof saved.model === "string" ? saved.model.trim() : "";
    return {
      ...defaults,
      speech: androidDefaults.speech,
      translationProvider: androidDefaults.translationProvider,
      ...preferences,
      transcription:
        saved.transcription ?? saved.speech ?? androidDefaults.transcription,
      ...(constrainedAndroid()
        ? {
            // Older releases saved automatic defaults as if they were user choices.
            speech:
              saved.localVoiceOptIn === true && saved.speech === "local"
                ? "local"
                : "cloud",
            transcription: "cloud",
            translationProvider:
              saved.localLanguageOptIn === true &&
              saved.translationProvider === "local"
                ? "local"
                : "cloud",
          }
        : {}),
      realtimeModel:
        saved.realtimeModel === "seed-realtime" ? "seed-realtime" : "seeduplex",
      narrationEnabled: saved.narrationEnabled === true,
      narrationProvider:
        saved.narrationProvider === "custom" ? "custom" : "system",
      narrationEngine:
        typeof saved.narrationEngine === "string" ? saved.narrationEngine : "",
      narrationEndpoint:
        typeof saved.narrationEndpoint === "string"
          ? saved.narrationEndpoint
          : "",
      narrationModel:
        typeof saved.narrationModel === "string" ? saved.narrationModel : "",
      narrationVoice:
        typeof saved.narrationVoice === "string" ? saved.narrationVoice : "",
      narrationKey:
        typeof saved.narrationKey === "string" ? saved.narrationKey : "",
      mathRecognition: saved.mathRecognition === "cloud" ? "cloud" : "local",
      endpoint: migrateResponseEndpoint(
        typeof preferences.endpoint === "string"
          ? preferences.endpoint
          : defaults.endpoint,
      ),
      model: model || defaults.model,
      ...(model && (saved.modelSource === "manual" || model !== defaults.model)
        ? { modelSource: "manual" }
        : {}),
      imageModel:
        saved.imageGenerationVersion !== 1 &&
        saved.imageModel === "doubao-seedream-5-0-flash-260915"
          ? defaults.imageModel
          : saved.imageModel?.trim() || defaults.imageModel,
    };
  } catch {
    return {
      ...defaults,
      speech: androidDefaults.speech,
      transcription: androidDefaults.transcription,
      translationProvider: androidDefaults.translationProvider,
    };
  }
};

export const SETTINGS_CHANGED = "fc-settings-changed";

export const saveSettings = (settings: Settings, rememberKey: boolean) => {
  sessionStorage.setItem(
    "fcboard-keys",
    JSON.stringify({
      apiKey: settings.apiKey,
      speechKey: settings.speechKey,
      narrationKey: settings.narrationKey,
    }),
  );
  localStorage.setItem(
    "fcboard-settings",
    JSON.stringify({
      ...settings,
      ...(constrainedAndroid()
        ? {
            localVoiceOptIn: settings.speech === "local",
            localLanguageOptIn: settings.translationProvider === "local",
          }
        : {}),
      endpoint: migrateResponseEndpoint(settings.endpoint),
      imageGenerationVersion: 1,
      apiKey: rememberKey ? settings.apiKey : "",
      speechKey: rememberKey ? settings.speechKey : "",
      narrationKey: rememberKey ? settings.narrationKey : "",
    }),
  );
  window.dispatchEvent(new Event(SETTINGS_CHANGED));
};

export const currentSettings = (): Settings => {
  const settings = loadSettings();
  try {
    return {
      ...settings,
      ...JSON.parse(sessionStorage.getItem("fcboard-keys") || "{}"),
    };
  } catch {
    return settings;
  }
};

const languageConfigured = (settings: Settings) =>
  settings.translationProvider === "local" || !!settings.apiKey.trim();

export const teachingToolVisibility = () => {
  const limited = constrainedAndroid();
  const settings = currentSettings();
  return {
    languagePen: !limited || languageConfigured(settings),
    voiceCommands:
      !limited || settings.speech === "local" || !!settings.speechKey.trim(),
  };
};

export const inkAssistCanStart = (mode: string) => {
  const settings = currentSettings();
  if (mode === "language") {
    return languageConfigured(settings);
  }
  return (
    (mode !== "function" && mode !== "calculation") ||
    settings.mathRecognition !== "cloud" ||
    !!settings.apiKey.trim()
  );
};

export const customSpeechInput = (
  settings = currentSettings(),
  provider = settings.transcription,
) => {
  if (provider !== "custom") {
    return;
  }
  try {
    const endpoint = validateEndpoint(settings.speechEndpoint.trim());
    if (
      !/\/(?:audio\/speech|tts\/create)\/?$/.test(new URL(endpoint).pathname)
    ) {
      return endpoint;
    }
  } catch {}
};

export const validateEndpoint = (value: string) => {
  const url = new URL(value);
  const octets = url.hostname.split(".").map(Number);
  const isIPv4 =
    octets.length === 4 &&
    octets.every((part) => Number.isInteger(part) && part >= 0 && part <= 255);
  const local =
    url.hostname === "localhost" ||
    (isIPv4 &&
      (octets[0] === 127 ||
        octets[0] === 10 ||
        (octets[0] === 192 && octets[1] === 168) ||
        (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)));
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error(
      t("fcboard.use_an_https_endpoint_or_a_local_network_http_endpoint"),
    );
  }
  if (url.username || url.password) {
    throw new Error(t("fcboard.enter_the_key_in_the_api_key_field"));
  }
  return url.href;
};
