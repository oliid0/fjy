import { t } from "@fcboard/fcboard/i18n";

import { quizText, quizDiagram } from "./quizContent";
import { documentCanvasBlob } from "./documentReader";
import { rasterPagesPdf } from "./pagePdf";

import type { QuizRecord } from "./quizHistory";

/** A4 canvas pages use the same escaped text/MathJax SVG as the live cards.
 * Unicode stays in the system font; no network fonts or model requests.
 */
export const quizPdf = async (
  records: readonly QuizRecord[],
  signal: AbortSignal,
) => {
  if (
    !records.length ||
    records.some(
      (record) =>
        record.status !== "completed" || !record.quiz?.questions.length,
    )
  ) {
    throw new Error(t("fcboard.generate_a_quiz_first"));
  }
  await document.fonts?.ready;
  const pages: Blob[] = [];
  const width = 1240;
  const height = 1754;
  const margin = 72;
  let canvas: HTMLCanvasElement | undefined;
  let context!: CanvasRenderingContext2D;
  let y = margin;
  const nextPage = async () => {
    signal.throwIfAborted();
    if (canvas) {
      pages.push(await documentCanvasBlob(canvas, "image/jpeg"));
    }
    canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error(t("fcboard.could_not_capture_document"));
    }
    context = ctx;
    context.fillStyle = "white";
    context.fillRect(0, 0, width, height);
    context.fillStyle = "#20232d";
    context.textBaseline = "top";
    y = margin;
  };
  const loadImage = async (src: string) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    signal.throwIfAborted();
    return image;
  };
  const paragraph = async (
    text: string,
    size = 28,
    bold = false,
    indent = 0,
  ) => {
    const root = document.createElement("div");
    root.innerHTML = quizText(text);
    const font = `${bold ? "600 " : ""}${size}px sans-serif`;
    type Token = {
      text?: string;
      image?: HTMLImageElement;
      width: number;
      height: number;
    };
    let line: Token[] = [];
    let lineWidth = 0;
    const available = width - margin * 2 - indent;
    const flush = async () => {
      const lineHeight = Math.max(
        size * 1.45,
        ...line.map((token) => token.height),
      );
      if (y + lineHeight > height - margin) {
        await nextPage();
      }
      let x = margin + indent;
      context.font = font;
      for (const token of line) {
        if (token.image) {
          context.drawImage(token.image, x, y, token.width, token.height);
        } else {
          context.fillText(token.text || "", x, y + (lineHeight - size) / 2);
        }
        x += token.width;
      }
      y += lineHeight + 5;
      line = [];
      lineWidth = 0;
    };
    const append = async (token: Token) => {
      if (line.length && lineWidth + token.width > available) {
        await flush();
      }
      line.push(token);
      lineWidth += token.width;
    };
    const walk = async (node: Node) => {
      signal.throwIfAborted();
      if (node.nodeType === Node.TEXT_NODE) {
        for (const word of (node.textContent || "").match(
          /\n|[^\S\n]+|[\u2e80-\u9fff]|[^\s\u2e80-\u9fff]+/gu,
        ) || []) {
          if (word === "\n") {
            await flush();
            continue;
          }
          context.font = font;
          if (context.measureText(word).width > available) {
            for (const char of Array.from(word)) {
              context.font = font;
              await append({
                text: char,
                width: context.measureText(char).width,
                height: size * 1.45,
              });
            }
          } else {
            await append({
              text: word,
              width: context.measureText(word).width,
              height: size * 1.45,
            });
          }
        }
        return;
      }
      if (node instanceof HTMLImageElement) {
        const image = await loadImage(node.src);
        const scale = Math.min(
          size / 16,
          available / Math.max(1, parseFloat(node.style.width)),
          (height - margin * 2 - size * 1.45) /
            Math.max(1, parseFloat(node.style.height)),
        );
        const w = parseFloat(node.style.width) * scale;
        const h = parseFloat(node.style.height) * scale;
        await append({ image, width: w, height: h });
        return;
      }
      const block =
        node instanceof HTMLElement && node.classList.contains("math-display");
      if (block && line.length) {
        await flush();
      }
      for (const child of node.childNodes) {
        await walk(child);
      }
      if (block && line.length) {
        await flush();
      }
    };
    for (const node of root.childNodes) {
      await walk(node);
    }
    if (line.length) {
      await flush();
    }
    y += 8;
  };
  const picture = async (src: string) => {
    const image = await loadImage(src);
    const scale = Math.min(
      (width - margin * 2) / image.naturalWidth,
      ((height - margin * 2) * 0.6) / image.naturalHeight,
    );
    const w = image.naturalWidth * scale;
    const h = image.naturalHeight * scale;
    if (y + h + 16 > height - margin) {
      await nextPage();
    }
    context.drawImage(image, (width - w) / 2, y, w, h);
    y += h + 16;
  };
  for (const record of records) {
    await nextPage();
    await paragraph(record.title, 36, true);
    await paragraph(new Date(record.createdAt).toLocaleString(), 20);
    for (const [index, question] of record.quiz!.questions.entries()) {
      y += 18;
      await paragraph(
        `${index + 1}. ${t(`fcboard.aiMessages.quizType_${question.type}`)}`,
        26,
        true,
      );
      await paragraph(question.question);
      for (const [choice, option] of (question.options || []).entries()) {
        await paragraph(
          `${String.fromCharCode(65 + choice)}. ${option}`,
          26,
          false,
          20,
        );
      }
      if (question.image) {
        if (question.image.status !== "ready" || !question.image.dataURL) {
          throw new Error(
            question.image.error || t("fcboard.quizLibrary.diagramUnavailable"),
          );
        }
        await picture(question.image.dataURL);
        await paragraph(question.image.caption, 20);
      } else if (question.diagram) {
        quizDiagram(question.diagram);
        await picture(
          `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
            question.diagram.svg,
          )}`,
        );
        await paragraph(question.diagram.caption, 20);
      }
      await paragraph(t("fcboard.aiMessages.quiz_answer"), 24, true);
      const answers =
        question.type === "true_false"
          ? question.answer.map((answer) =>
              t(
                answer === "true"
                  ? "fcboard.aiMessages.quiz_true"
                  : "fcboard.aiMessages.quiz_false",
              ),
            )
          : question.answer;
      for (const answer of answers) {
        await paragraph(answer, 24);
      }
      for (const step of question.steps || []) {
        await paragraph(step, 24);
      }
      if (question.explanation) {
        await paragraph(question.explanation, 24);
      }
      if (question.solutionDiagram) {
        quizDiagram(question.solutionDiagram);
        await picture(
          `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
            question.solutionDiagram.svg,
          )}`,
        );
        await paragraph(question.solutionDiagram.caption, 20);
      }
    }
    for (const source of record.quiz!.sources) {
      await paragraph(`${source.title} — ${source.url}`, 18);
    }
  }
  signal.throwIfAborted();
  pages.push(await documentCanvasBlob(canvas!, "image/jpeg"));
  return rasterPagesPdf(pages, signal);
};
