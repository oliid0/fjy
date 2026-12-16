import { Capacitor } from "@capacitor/core";
import { t } from "@fcboard/fcboard/i18n";
import { exportToBlob } from "@fcboard/fcboard";
import { getDataURL } from "@fcboard/fcboard/data/blob";
import { getSelectedElements, getCommonBounds } from "@fcboard/element";

import type { FcboardElement } from "@fcboard/element/types";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { withAILanguagePolicy } from "./aiLocale";

import {
  AIRequestTimeoutError,
  AIStream,
  postAI,
  readAIResult,
} from "./aiTransport";
import {
  visionModel,
  currentSettings,
  defaults,
  responsesEndpoint,
} from "./settings";
import { Classroom, captureRegion } from "./native";
import { handwritingText } from "./handwriting";
import { boardCanvasSize, boardPageExportOptions } from "./boardExport";

import type { AIResponseLanguage } from "./aiLocale";

import type { Settings } from "./settings";
import type { ContentRect } from "./placement";

type Content =
  | string
  | (
      | { type: "text"; text: string }
      | { type: "image_url"; image_url: { url: string } }
    )[];
export type SummaryPdf = { filename: string; data: string };

export type Message = {
  role: "system" | "user" | "assistant";
  content: Content;
};

export const chat = async (
  messages: Message[],
  signal?: AbortSignal,
  settings: Settings = currentSettings(),
  options: {
    maxTokens?: number;
    pdf?: SummaryPdf;
    responseLanguage?: AIResponseLanguage;
    onDelta?: (text: string) => void;
    onReset?: () => void;
    timeoutMs?: number;
    webSearch?: boolean;
    chatSearch?: (sources: { title: string; url: string }[]) => void;
    jsonObject?: boolean;
    quickVision?: boolean;
    directOutput?: boolean;
    reasoningEffort?: "low" | "medium";
    stream?: boolean;
    visualModel?: string;
  } = {},
): Promise<string> => {
  const visual =
    !!options.pdf ||
    messages.some(
      (message) =>
        Array.isArray(message.content) &&
        message.content.some((part) => part.type === "image_url"),
    );
  const model = visual
    ? options.visualModel?.trim() || visionModel(settings)
    : settings.model.trim();
  if (!settings.apiKey || !model) {
    throw new Error(
      t(
        "fcboard.set_an_api_key_and_a_vision_model_or_endpoint_id_in_ai_settings",
      ),
    );
  }
  const streaming =
    !!options.pdf ||
    !!options.stream ||
    !!options.onDelta ||
    !!options.webSearch;
  const endpoint = new URL(responsesEndpoint(settings.endpoint));
  const builtIn =
    endpoint.href === defaults.endpoint &&
    model === defaults.model &&
    settings.modelSource !== "manual";
  if (!streaming) {
    endpoint.pathname = endpoint.pathname.replace(
      /\/responses$/,
      "/chat/completions",
    );
  }
  const url = endpoint.href;
  const ark = endpoint.hostname === "ark.cn-beijing.volces.com";
  const reasoningEffort =
    ark &&
    !streaming &&
    !options.chatSearch &&
    !options.quickVision &&
    /^doubao-seed-(?:2-1-|evolving$)/.test(model) &&
    options.reasoningEffort;
  // Ark's low-latency Responses API supports custom functions, while
  // web_search requires the ordinary tier.
  const fast = builtIn && streaming && !visual && !options.webSearch;
  const localizedMessages = withAILanguagePolicy(
    messages,
    options.responseLanguage,
  );
  const body = {
    model,
    ...(streaming
      ? {
          input: [
            ...localizedMessages.map((message) => ({
              role: message.role,
              content:
                typeof message.content === "string"
                  ? message.content
                  : message.content.map((part) =>
                      part.type === "text"
                        ? { type: "input_text", text: part.text }
                        : {
                            type: "input_image",
                            image_url: part.image_url.url,
                          },
                    ),
            })),
            ...(options.pdf
              ? [
                  {
                    role: "user",
                    content: [
                      {
                        type: "input_file",
                        filename: options.pdf.filename,
                        file_data: options.pdf.data,
                      },
                    ],
                  },
                ]
              : []),
          ],
        }
      : { messages: localizedMessages }),
    stream: streaming,
    ...(reasoningEffort
      ? { thinking: { type: "enabled" }, reasoning_effort: reasoningEffort }
      : ark &&
        ((options.directOutput && builtIn) ||
          (options.quickVision && visual && model === defaults.model) ||
          (options.chatSearch && /^doubao-seed-2-1-/.test(model)))
      ? { thinking: { type: "disabled" } }
      : {}),
    ...(options.webSearch ? { tools: [{ type: "web_search" }] } : {}),
    ...(options.chatSearch ? { web_search_options: {} } : {}),
    ...(options.jsonObject && (builtIn || !streaming)
      ? streaming
        ? { text: { format: { type: "json_object" } } }
        : { response_format: { type: "json_object" } }
      : {}),
    ...(options.maxTokens
      ? {
          [streaming
            ? "max_output_tokens"
            : ark && options.chatSearch
            ? "max_completion_tokens"
            : "max_tokens"]: options.maxTokens,
        }
      : {}),
  };
  const controller = new AbortController();
  const cancel = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) {
    cancel();
  }
  const timeoutMs = Math.max(1000, Math.min(90000, options.timeoutMs || 90000));
  const timer = setTimeout(
    () => controller.abort(new AIRequestTimeoutError()),
    timeoutMs,
  );
  let unsubscribe = () => {};
  try {
    controller.signal.throwIfAborted();
    const cancelled = new Promise<never>((_, reject) => {
      const abort = () => reject(controller.signal.reason);
      controller.signal.addEventListener("abort", abort, { once: true });
      unsubscribe = () => controller.signal.removeEventListener("abort", abort);
    });
    const request = async (accelerated: boolean): Promise<string> => {
      const attempt = new AbortController();
      const abortAttempt = () => attempt.abort(controller.signal.reason);
      controller.signal.addEventListener("abort", abortAttempt, { once: true });
      // Leave time for ordinary inference if fast stalls instead of consuming
      // the whole request deadline. Only cancellable transports opt into fast.
      let fastTimer: ReturnType<typeof setTimeout> | undefined;
      const renewFastDeadline = () => {
        clearTimeout(fastTimer);
        if (accelerated) {
          fastTimer = setTimeout(
            () => attempt.abort(new Error("Fast request timed out")),
            Math.min(30000, timeoutMs / 2),
          );
        }
      };
      renewFastDeadline();
      // Callers with no reset hook receive a fast preview only after completion.
      // This lets a failed partial fast stream be discarded without duplicate text.
      const deferPreview = accelerated && !!options.onDelta && !options.onReset;
      const output = new AIStream((delta) => {
        if (
          !controller.signal.aborted &&
          !attempt.signal.aborted &&
          !deferPreview
        ) {
          options.onDelta?.(delta);
        }
      }, options.jsonObject);
      try {
        const response = await postAI(
          url,
          settings.apiKey,
          accelerated ? { ...body, service_tier: "fast" } : body,
          attempt.signal,
          (chunk) => {
            renewFastDeadline();
            output.push(chunk);
          },
        );
        controller.signal.throwIfAborted();
        attempt.signal.throwIfAborted();
        if (response.status < 200 || response.status >= 300) {
          let detail = t("fcboard.check_the_endpoint_model_and_api_key");
          try {
            detail = JSON.parse(response.data).error?.message || detail;
          } catch {
            /* Non-JSON gateway. */
          }
          throw new Error(
            t("fcboard.ai_request_failed_status_detail", {
              status: response.status,
              detail,
            }),
          );
        }
        const result = response.stream
          ? output.finish()
          : readAIResult(
              response.data,
              streaming ? "responses" : "chat",
              options.jsonObject,
            );
        if (options.chatSearch && !response.stream) {
          const reply = JSON.parse(response.data);
          const annotations = reply.choices?.[0]?.message?.annotations;
          const sources = Array.isArray(annotations)
            ? annotations.flatMap((item) => {
                const citation = item?.url_citation;
                if (
                  item?.type !== "url_citation" ||
                  typeof citation?.title !== "string" ||
                  typeof citation?.url !== "string"
                ) {
                  return [];
                }
                try {
                  const url = new URL(citation.url);
                  return ["http:", "https:"].includes(url.protocol)
                    ? [
                        {
                          title: citation.title.slice(0, 500) || url.hostname,
                          url: url.href,
                        },
                      ]
                    : [];
                } catch {
                  return [];
                }
              })
            : [];
          options.chatSearch(sources);
        }
        if (!response.stream || deferPreview) {
          options.onDelta?.(result);
        }
        return result;
      } catch (failure) {
        controller.signal.throwIfAborted();
        // Retry once with the same endpoint/model/input and ordinary parameters.
        if (accelerated) {
          options.onReset?.();
          return request(false);
        }
        throw failure;
      } finally {
        clearTimeout(fastTimer);
        controller.signal.removeEventListener("abort", abortAttempt);
      }
    };
    return await Promise.race([request(fast), cancelled]);
  } finally {
    clearTimeout(timer);
    unsubscribe();
    signal?.removeEventListener("abort", cancel);
  }
};

export const selectedBoardElements = (api: FcboardImperativeAPI) =>
  getSelectedElements(api.getSceneElements(), api.getAppState(), {
    includeBoundTextElement: true,
    includeElementsInFrames: true,
  });

export const boardContext = async (
  api: FcboardImperativeAPI,
  wholeBoard = false,
  snapshot?: readonly FcboardElement[],
  region?: ContentRect,
  captureImage = true,
  background = true,
  visibleSurface = true,
): Promise<{
  elements: readonly FcboardElement[];
  text: string;
  image?: string;
  imageViewport?: ContentRect;
}> => {
  const all = api.getSceneElements();
  const selected = selectedBoardElements(api);
  const elements =
    snapshot || (!wholeBoard && selected.length ? selected : all);
  const text = [
    ...elements
      .filter((el) => el.type === "text")
      .map((el) => (el.type === "text" ? el.text : "")),
    ...handwritingText(elements),
    ...elements.flatMap((element) => {
      const resource = element.customData?.fcInteractiveResource;
      return resource?.title ? [resource.title] : [];
    }),
  ].join("\n");
  if (!captureImage || (!elements.length && !wholeBoard && !region)) {
    return { elements, text, image: undefined };
  }
  if (visibleSurface && background && Capacitor.isNativePlatform()) {
    const state = api.getAppState();
    const zoom = state.zoom.value;
    const padding = 8 / zoom;
    const [left, top, right, bottom] = getCommonBounds(elements);
    const bounds =
      region ||
      (wholeBoard
        ? {
            left: -state.scrollX,
            top: -state.scrollY,
            right: state.width / zoom - state.scrollX,
            bottom: state.height / zoom - state.scrollY,
          }
        : {
            left: left - padding,
            top: top - padding,
            right: right + padding,
            bottom: bottom + padding,
          });
    const offsetLeft = state.offsetLeft || 0;
    const offsetTop = state.offsetTop || 0;
    const area = captureRegion({
      left: offsetLeft + (bounds.left + state.scrollX) * zoom,
      top: offsetTop + (bounds.top + state.scrollY) * zoom,
      right: offsetLeft + (bounds.right + state.scrollX) * zoom,
      bottom: offsetTop + (bounds.bottom + state.scrollY) * zoom,
    });
    if (!area) {
      throw new Error(
        t(
          "fcboard.selection_is_outside_the_visible_document_circle_the_area_again",
        ),
      );
    }
    const { image } = await Classroom.captureFrame({ region: area });
    return {
      elements,
      text,
      image,
      imageViewport: {
        left: (area.x * innerWidth - offsetLeft) / zoom - state.scrollX,
        top: (area.y * innerHeight - offsetTop) / zoom - state.scrollY,
        right:
          ((area.x + area.width) * innerWidth - offsetLeft) / zoom -
          state.scrollX,
        bottom:
          ((area.y + area.height) * innerHeight - offsetTop) / zoom -
          state.scrollY,
      },
    };
  }
  if (
    visibleSurface &&
    (region || wholeBoard) &&
    background &&
    !document.documentElement.classList.contains("fc-native-scene")
  ) {
    const state = api.getAppState();
    const canvas = document.querySelector<HTMLCanvasElement>(
      `.fcboard[data-fcboard-id="${api.id}"] canvas.fcboard__canvas.static`,
    );
    if (canvas) {
      const scale = canvas.width / state.width;
      const left = region
        ? Math.max(0, (region.left + state.scrollX) * state.zoom.value)
        : 0;
      const top = region
        ? Math.max(0, (region.top + state.scrollY) * state.zoom.value)
        : 0;
      const right = region
        ? Math.min(
            state.width,
            (region.right + state.scrollX) * state.zoom.value,
          )
        : state.width;
      const bottom = region
        ? Math.min(
            state.height,
            (region.bottom + state.scrollY) * state.zoom.value,
          )
        : state.height;
      if (right > left && bottom > top) {
        const output = document.createElement("canvas");
        const factor = Math.min(
          scale,
          1280 / Math.max(right - left, bottom - top),
        );
        output.width = Math.max(1, Math.ceil((right - left) * factor));
        output.height = Math.max(1, Math.ceil((bottom - top) * factor));
        const context = output.getContext("2d")!;
        context.fillStyle = "#fff";
        context.fillRect(0, 0, output.width, output.height);
        context.fillStyle = state.viewBackgroundColor || "#fff";
        context.fillRect(0, 0, output.width, output.height);
        const layers = document.querySelectorAll<HTMLCanvasElement>(
          `.fcboard[data-fcboard-id="${api.id}"] canvas.fcboard__canvas.static, .fcboard[data-fcboard-id="${api.id}"] canvas.fcboard__canvas.new-element`,
        );
        for (const layer of layers) {
          if (!layer.width || !layer.height) {
            continue;
          }
          const scaleX = layer.width / state.width;
          const scaleY = layer.height / state.height;
          context.drawImage(
            layer,
            left * scaleX,
            top * scaleY,
            (right - left) * scaleX,
            (bottom - top) * scaleY,
            0,
            0,
            output.width,
            output.height,
          );
        }
        const imageViewport = {
          left: left / state.zoom.value - state.scrollX,
          top: top / state.zoom.value - state.scrollY,
          right: right / state.zoom.value - state.scrollX,
          bottom: bottom / state.zoom.value - state.scrollY,
        };
        return {
          elements,
          text,
          image: output.toDataURL("image/png"),
          imageViewport,
        };
      }
      throw new Error(
        t(
          "fcboard.selection_is_outside_the_visible_document_circle_the_area_again",
        ),
      );
    }
  }
  if (!visibleSurface && wholeBoard && background) {
    const state = api.getAppState();
    const blob = await exportToBlob({
      ...boardPageExportOptions(
        { elements, files: api.getFiles(), view: state },
        boardCanvasSize(state),
        1280,
      ),
      mimeType: "image/png",
    });
    return { elements, text, image: await getDataURL(blob) };
  }
  if (!elements.length) {
    return { elements, text };
  }
  const [left, top, right, bottom] = getCommonBounds(elements);
  const blob = await exportToBlob({
    elements,
    files: api.getFiles(),
    appState: {
      ...api.getAppState(),
      exportBackground: background,
      exportWithDarkMode: false,
    },
    mimeType: "image/png",
    ...(background
      ? {}
      : {
          exportPadding: Math.max(
            16,
            Math.ceil(Math.max(right - left, bottom - top) / 30),
          ),
        }),
    maxWidthOrHeight: 1600,
  });
  return { elements, text, image: await getDataURL(blob) };
};

export const visualMessage = (text: string, image?: string): Message => ({
  role: "user",
  content: image
    ? [
        { type: "text", text },
        { type: "image_url", image_url: { url: image } },
      ]
    : text,
});

export const imageCropRegion = (
  bounds: ContentRect,
  imageViewport: ContentRect,
): ContentRect => {
  const width = imageViewport.right - imageViewport.left;
  const height = imageViewport.bottom - imageViewport.top;
  return {
    left: (bounds.left - imageViewport.left) / width,
    right: (bounds.right - imageViewport.left) / width,
    top: (bounds.top - imageViewport.top) / height,
    bottom: (bounds.bottom - imageViewport.top) / height,
  };
};

export const cropImage = async (
  dataURL: string,
  region: { left: number; top: number; right: number; bottom: number },
  signal: AbortSignal,
) => {
  signal.throwIfAborted();
  const image = new Image();
  image.src = dataURL;
  await image.decode();
  signal.throwIfAborted();
  const left = Math.max(0, Math.min(1, region.left));
  const top = Math.max(0, Math.min(1, region.top));
  const right = Math.max(left, Math.min(1, region.right));
  const bottom = Math.max(top, Math.min(1, region.bottom));
  if (right <= left || bottom <= top) {
    throw new Error(
      t(
        "fcboard.selection_is_outside_the_visible_document_circle_the_area_again",
      ),
    );
  }
  const scale = Math.min(
    1,
    1280 /
      Math.max(
        (right - left) * image.naturalWidth,
        (bottom - top) * image.naturalHeight,
      ),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(
    1,
    Math.ceil((right - left) * image.naturalWidth * scale),
  );
  canvas.height = Math.max(
    1,
    Math.ceil((bottom - top) * image.naturalHeight * scale),
  );
  canvas
    .getContext("2d")!
    .drawImage(
      image,
      left * image.naturalWidth,
      top * image.naturalHeight,
      (right - left) * image.naturalWidth,
      (bottom - top) * image.naturalHeight,
      0,
      0,
      canvas.width,
      canvas.height,
    );
  return canvas.toDataURL("image/png");
};

export const parseJSON = (text: string): unknown =>
  JSON.parse(
    text.replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, ""),
  );
