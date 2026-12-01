import { Capacitor } from "@capacitor/core";
import { t } from "@fcboard/fcboard/i18n";

import { cropImage, imageCropRegion } from "./ai";
import { classroomCommands } from "./commands";
import { Classroom, captureRegion } from "./native";

import type { ContentRect } from "./placement";

export const captureDocumentRegion = async (
  bounds: ContentRect,
  signal: AbortSignal,
) => {
  signal.throwIfAborted();
  if (Capacitor.isNativePlatform()) {
    const source = classroomCommands.read("document") as
      | {
          viewport: {
            left: number;
            top: number;
            width: number;
            scroll: number;
          };
        }
      | undefined;
    const view = source?.viewport;
    const scale = (view?.width || 0) / 1000;
    const region =
      view &&
      captureRegion({
        left: view.left + bounds.left * scale,
        right: view.left + bounds.right * scale,
        top: view.top + (bounds.top - view.scroll) * scale,
        bottom: view.top + (bounds.bottom - view.scroll) * scale,
      });
    if (!region) {
      throw new Error(
        t(
          "fcboard.selection_is_outside_the_visible_document_circle_the_area_again",
        ),
      );
    }
    const frame = await Classroom.captureFrame({ region });
    signal.throwIfAborted();
    return frame.image;
  }
  const frame = (await classroomCommands.execute({
    name: "document.snapshot",
  })) as {
    image: string;
    imageViewport: ContentRect;
  };
  return cropImage(
    frame.image,
    imageCropRegion(bounds, frame.imageViewport),
    signal,
  );
};
