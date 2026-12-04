import { t } from "@fcboard/fcboard/i18n";
import { getCommonBounds } from "@fcboard/element";
import { getDataURL } from "@fcboard/fcboard/data/blob";

import type { FileId } from "@fcboard/element/types";

import type {
  BinaryFileData,
  DataURL,
  FcboardImperativeAPI,
} from "@fcboard/fcboard/types";

import { postAI } from "./aiTransport";

import { currentSettings, validateEndpoint } from "./settings";
import { contentViewport, insertElements, insertionPoint } from "./board";
import { classroomCommands } from "./commands";
import { selectionSignature } from "./selection";
import { findVisibleContentPosition, NoVisibleSpaceError } from "./placement";
import { hasResultPages, writeResultPage } from "./resultPages";

import type { ContentRect } from "./placement";

export type GeneratedImage = {
  dataURL: DataURL;
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  width: number;
  height: number;
};
export type ImagePlacement = {
  bounds?: ContentRect;
  replaceIds?: string[];
  sourceSignature?: string;
  sourcePage?: number;
  referenceImage?: string;
  transparent?: boolean;
};

/** Produce a real preview without changing the board before the user chooses it. */
export const generateImage = async (
  prompt: string,
  signal: AbortSignal,
  placement: ImagePlacement = {},
): Promise<GeneratedImage> => {
  const settings = currentSettings();
  if (!settings.apiKey || !settings.imageModel.trim()) {
    throw new Error(
      t(
        "fcboard.functions_can_be_plotted_directly_set_an_image_model_id_in_settings_to_generate_illustrations",
      ),
    );
  }
  const endpoint = validateEndpoint(settings.endpoint);
  if (!/\/(chat\/completions|responses)\/?$/.test(endpoint)) {
    throw new Error(
      t("fcboard.image_generation_requires_an_ark_compatible_api_v3_endpoint"),
    );
  }
  const url = endpoint.replace(
    /\/(chat\/completions|responses)\/?$/,
    "/images/generations",
  );
  const body = {
    model: settings.imageModel.trim(),
    prompt,
    response_format: "b64_json",
    size: /^doubao-seedream-5-5-/.test(settings.imageModel)
      ? "1K"
      : /^doubao-seedream-5-0-(flash|pro)-/.test(settings.imageModel)
      ? "1.5K"
      : "2048x2048",
    output_format: "png",
    ...(placement.referenceImage ? { image: placement.referenceImage } : {}),
    ...(placement.transparent
      ? { background: "transparent" }
      : /^doubao-seedream-5-5-/.test(settings.imageModel)
      ? { background: "auto" }
      : {}),
    ...(/^doubao-seedream-5-0-pro-/.test(settings.imageModel)
      ? { optimize_prompt_options: { mode: "fast" } }
      : {}),
    watermark: false,
  };
  const requestImage = async (dataBody: Record<string, unknown>) => {
    signal.throwIfAborted();
    const response = await postAI(
      url,
      settings.apiKey,
      dataBody,
      signal,
      () => {},
    );
    const status = response.status;
    let data;
    try {
      data = JSON.parse(response.data);
    } catch {
      throw new Error(
        t("fcboard.image_generation_failed_status_message", {
          status,
          message:
            response.data.trim().slice(0, 200) ||
            t("fcboard.check_the_image_model_and_permissions"),
        }),
      );
    }
    signal.throwIfAborted();
    if (typeof data === "string") {
      data = JSON.parse(data);
    }
    if (status < 200 || status >= 300 || data?.error) {
      throw new Error(
        t("fcboard.image_generation_failed_status_message", {
          status,
          message:
            data?.error?.message ||
            t("fcboard.check_the_image_model_and_permissions"),
        }),
      );
    }
    const items = data?.data as
      | {
          b64_json?: string;
          url?: string;
          error?: { message?: string };
        }[]
      | undefined;
    const failure =
      Array.isArray(items) && items.find((item) => item.error)?.error;
    if (failure) {
      throw new Error(
        t("fcboard.image_generation_failed_status_message", {
          status,
          message:
            failure.message ||
            t("fcboard.check_the_image_model_and_permissions"),
        }),
      );
    }
    if (!Array.isArray(items) || !items.length) {
      throw new Error(t("fcboard.the_image_service_returned_no_valid_image"));
    }
    return items;
  };
  const decodeImage = async (encoded?: string) => {
    if (
      typeof encoded !== "string" ||
      !encoded.length ||
      encoded.length > 30_000_000
    ) {
      throw new Error(t("fcboard.the_image_service_returned_no_valid_image"));
    }
    const mimeType: "image/jpeg" | "image/webp" | "image/png" | undefined =
      encoded.startsWith("/9j/")
        ? "image/jpeg"
        : encoded.startsWith("UklGR")
        ? "image/webp"
        : encoded.startsWith("iVBORw0KGgo")
        ? "image/png"
        : undefined;
    if (!mimeType) {
      throw new Error(
        t("fcboard.the_image_service_returned_an_unsupported_format"),
      );
    }
    const dataURL = `data:${mimeType};base64,${encoded}` as DataURL;
    const image = new Image();
    image.src = dataURL;
    await image.decode();
    signal.throwIfAborted();
    return { image, dataURL, mimeType };
  };
  const item = (await requestImage(body))[0];
  let encoded = item.b64_json;
  if (!encoded && item.url) {
    const download = new URL(item.url);
    if (
      download.protocol !== "https:" ||
      download.username ||
      download.password
    ) {
      throw new Error(t("fcboard.the_image_service_returned_no_valid_image"));
    }
    const reply = await fetch(download, {
      signal,
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!reply.ok || Number(reply.headers.get("Content-Length")) > 22500000) {
      throw new Error(
        t("fcboard.image_generation_failed_status_message", {
          status: reply.status,
          message: t("fcboard.the_image_service_returned_no_valid_image"),
        }),
      );
    }
    const blob = await reply.blob();
    if (blob.size > 22500000) {
      throw new Error(t("fcboard.the_image_service_returned_no_valid_image"));
    }
    const dataURL = await getDataURL(blob);
    encoded = dataURL.slice(dataURL.indexOf(",") + 1);
  }
  const generated = await decodeImage(encoded);
  signal.throwIfAborted();
  return {
    dataURL: generated.dataURL,
    mimeType: generated.mimeType,
    width: generated.image.naturalWidth,
    height: generated.image.naturalHeight,
  };
};

/** Existing callers still generate and insert atomically; candidate menus may
 * insert a previously generated preview without a second network request. */
export const insertGeneratedImage = async (
  api: FcboardImperativeAPI,
  prompt: string,
  signal: AbortSignal,
  placement: ImagePlacement = {},
) => {
  const revision = classroomCommands.revision;
  const onDocument = classroomCommands.has("document.draw");
  const image = await generateImage(prompt, signal, placement);
  if (
    classroomCommands.revision !== revision ||
    onDocument !== classroomCommands.has("document.draw")
  ) {
    throw new DOMException("Canvas changed", "AbortError");
  }
  return insertImageResult(api, image, signal, placement);
};

export const insertImageResult = async (
  api: FcboardImperativeAPI,
  image: Omit<GeneratedImage, "mimeType"> & {
    mimeType: BinaryFileData["mimeType"];
  },
  signal: AbortSignal,
  placement: ImagePlacement = {},
) => {
  signal.throwIfAborted();
  const onDocument = classroomCommands.has("document.draw");
  const {
    dataURL,
    mimeType,
    width: naturalWidth,
    height: naturalHeight,
  } = image;
  if (
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    naturalWidth <= 0 ||
    naturalHeight <= 0
  ) {
    throw new Error(t("fcboard.the_image_service_returned_no_valid_image"));
  }
  if (
    !onDocument &&
    placement.sourceSignature &&
    selectionSignature(
      api
        .getSceneElements()
        .filter((element) => placement.replaceIds?.includes(element.id)),
    ) !== placement.sourceSignature
  ) {
    throw new DOMException("Source changed", "AbortError");
  }
  const layout = onDocument
    ? (classroomCommands.read("document.layout") as
        | {
            viewport: ContentRect;
            scale?: number;
            obstacles?: (ContentRect & { id: string })[];
          }
        | undefined)
    : undefined;
  const geometry = (target: FcboardImperativeAPI, keepSource = false) => {
    const viewport = layout?.viewport || contentViewport(target);
    const bounds = placement.bounds;
    const viewScale = layout?.scale || target.getAppState().zoom.value;
    const fitSource = !!placement.referenceImage && !!bounds;
    const scale = Math.min(
      (fitSource
        ? Math.max(1, bounds!.right - bounds!.left)
        : 400 / viewScale) / naturalWidth,
      (fitSource
        ? Math.max(1, bounds!.bottom - bounds!.top)
        : 400 / viewScale) / naturalHeight,
      (viewport.right - viewport.left) / naturalWidth,
      (viewport.bottom - viewport.top) / naturalHeight,
    );
    const excluded = keepSource ? [] : placement.replaceIds || [];
    const obstacles = layout?.obstacles
      ? layout.obstacles.filter((box) => !excluded.includes(box.id))
      : target
          .getSceneElements()
          .filter((element) => !excluded.includes(element.id))
          .map((element) => {
            const [left, top, right, bottom] = getCommonBounds([element]);
            return { left, top, right, bottom };
          });
    const attempts = hasResultPages(target) ? 1 : 16;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const width = naturalWidth * scale * 0.85 ** attempt;
      const height = naturalHeight * scale * 0.85 ** attempt;
      if (attempt && Math.max(width, height) * viewScale < 160) {
        break;
      }
      const preferred = bounds
        ? {
            x: (bounds.left + bounds.right - width) / 2,
            y: (bounds.top + bounds.bottom - height) / 2,
          }
        : insertionPoint(target, { width, height });
      const position = findVisibleContentPosition(
        preferred,
        { width, height },
        viewport,
        obstacles,
        8 / viewScale,
      );
      if (position) {
        return { ...position, width, height };
      }
    }
    throw new NoVisibleSpaceError(
      t(
        "fcboard.there_is_not_enough_visible_space_leave_some_room_for_writing",
      ),
    );
  };
  if (onDocument) {
    const shape = geometry(api);
    const id = crypto.randomUUID();
    await classroomCommands.execute({
      name: "document.draw",
      args: {
        lesson: "image",
        progress: 1,
        image: dataURL,
        replaceIds: placement.replaceIds,
        sourceSignature: placement.sourceSignature,
        sourcePage: placement.sourcePage,
        signal,
        shape: { id, type: "image", ...shape },
      },
    });
    return [id];
  }
  const write = (target: FcboardImperativeAPI, keepSource = false) => {
    const shape = geometry(target, keepSource);
    const fileId = crypto.randomUUID() as FileId;
    target.addFiles([{ id: fileId, dataURL, mimeType, created: Date.now() }]);
    return insertElements(
      target,
      [{ type: "image", ...shape, fileId }],
      keepSource ? [] : placement.replaceIds || [],
    );
  };
  try {
    return write(api);
  } catch (failure) {
    if (!(failure instanceof NoVisibleSpaceError)) {
      throw failure;
    }
    const source = api
      .getSceneElements()
      .filter((element) => placement.replaceIds?.includes(element.id));
    const moved = writeResultPage(api, source, (target) => write(target, true));
    if (moved) {
      return moved;
    }
    throw failure;
  }
};
