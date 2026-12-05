import { t } from "@fcboard/fcboard/i18n";

import { chat, cropImage, parseJSON, visualMessage } from "./ai";
import { currentSettings } from "./settings";

export const creativeImagePlan = async (image: string, signal: AbortSignal) => {
  const reply = await chat(
    [
      {
        role: "system",
        content:
          'Understand this handwritten image-generation request. Read all handwriting as the user’s instructions. Distinguish writing from actual non-text strokes. Return a single JSON object {"prompt":"complete image-generation prompt","transparent":false,"sketch":null}. Translate the user’s intent into an accurate prompt, honoring every constraint. Default to a photorealistic rendering of an unlabelled sketch. Set transparent to true if the user asks for no background, an isolated cutout or transparency. With no actual sketch keep sketch null; for a drawing provide normalized {left,top,right,bottom} coordinates between 0 and 1 of the drawing only, excluding separate handwriting. Do not include the instructions as text in the resulting picture. Return an empty prompt only for wholly unreadable content.',
      },
      visualMessage("Read the selection and prepare the image request.", image),
    ],
    signal,
    currentSettings(),
    {
      quickVision: true,
      jsonObject: true,
      responseLanguage: "explicit",
      maxTokens: 1200,
    },
  );
  const plan = parseJSON(reply) as {
    prompt?: string;
    transparent?: boolean;
    sketch?: {
      left: number;
      top: number;
      right: number;
      bottom: number;
    } | null;
  } | null;
  if (
    typeof plan?.prompt !== "string" ||
    !plan.prompt.trim() ||
    plan.prompt.length > 5000
  ) {
    throw new Error(t("fcboard.no_content_recognized_select_the_area_again"));
  }
  const { sketch } = plan;
  const referenceImage =
    sketch &&
    [sketch.left, sketch.top, sketch.right, sketch.bottom].every(
      (value) => Number.isFinite(value) && value >= 0 && value <= 1,
    ) &&
    sketch.right > sketch.left &&
    sketch.bottom > sketch.top
      ? await cropImage(image, sketch, signal)
      : undefined;
  return {
    prompt: plan.prompt.trim(),
    transparent: plan.transparent === true,
    referenceImage,
  };
};
