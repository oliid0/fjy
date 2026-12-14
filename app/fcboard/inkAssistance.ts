import { getLanguage, t } from "@fcboard/fcboard/i18n";
import {
  CaptureUpdateAction,
  convertToFcboardElements,
} from "@fcboard/fcboard";
import {
  getCommonBounds,
  LinearElementEditor,
  newElementWith,
} from "@fcboard/element";

import type { FcboardElementSkeleton } from "@fcboard/element/transform";

import type { FcboardTextElement } from "@fcboard/element/types";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import {
  currentSettings,
  inkAssistCanStart,
  SETTINGS_CHANGED,
} from "./settings";

import { insertMagicInk } from "./magicPen";
import { InkRequests, extendsInkRequest } from "./inkRequests";
import { calculationInk } from "./calculationInk";
import { noteLocalInferenceActivity } from "./localInferenceQueue";

import { handwritingImage } from "./handwritingImage";
import { classroomCommands } from "./commands";
import { selectionSignature } from "./selection";
import { inkLineHeight } from "./handwriting";
import { boardInk } from "./digitalInk";
import { contentViewport, insertText } from "./board";
import { languageInkSignature } from "./languageStudy";
import { LiveTableWriting } from "./liveTableWriting";
import { shrinkBoardErasure } from "./insertionWritingTables";
import {
  growWritingInsertionHeight,
  readSceneInsertions,
  renderInsertion,
} from "./insertObjects";
import {
  latestShapeInk,
  recognizeAngleMark,
  recognizedShapeParts,
} from "./shapeRecognition";
import {
  boardWritingParts,
  insertionWritingTargets,
  insertionWritingForStroke,
  insertionWritingText,
  insertionWritingTextIds,
} from "./insertionWriting";
import { insertionLabelParts } from "./insertionLabels";
import {
  calculationAnswerText,
  inkAssistMode,
  inkRecognitionDelay,
  prepareInkAssist,
  recognizeInkContent,
  recordMathPhase,
  retainLanguageInk,
} from "./inkRecognition";

/** Smart pen modes keep the real ink until a complete, still-current recognition is ready. */
export const observeInkAssistance = (
  api: FcboardImperativeAPI,
  onBusy: (busy: boolean) => void,
  onError: (failure: unknown) => void,
) => {
  const seen = new Set(api.getSceneElements().map((element) => element.id));
  const insertionParts = new Map<
    string,
    import("@fcboard/element/types").FcboardElement
  >();
  const smartInk = new Set<string>();
  const unobserveScene = api.onSceneMutation?.((updated, removed) => {
    for (const id of removed) {
      insertionParts.delete(id);
      smartInk.delete(id);
    }
    for (const element of updated) {
      if (
        !element.isDeleted &&
        (element.type === "rectangle" ||
          element.type === "text" ||
          element.customData?.fcInsertion?.inkCell !== undefined) &&
        element.customData?.fcInsertion
      ) {
        insertionParts.set(element.id, element);
      } else {
        insertionParts.delete(element.id);
      }
      if (
        !element.isDeleted &&
        element.type === "freedraw" &&
        inkAssistMode(element.customData?.fcInk?.assist)
      ) {
        smartInk.add(element.id);
      } else {
        smartInk.delete(element.id);
      }
    }
  });
  const getWritingParts = () =>
    boardWritingParts(
      unobserveScene ? [...insertionParts.values()] : api.getSceneElements(),
    );
  const failed = new Set<string>();
  const settled = new Set<string>();
  const writing = new Map<string, Parameters<typeof boardInk>[0][number]>();
  const requests = new InkRequests();
  let recentTextLine:
    | {
        lastBounds: readonly [number, number, number, number];
        parts: Map<string, number>;
      }
    | undefined;
  const provisionalResults = new Map<
    string,
    {
      mode: "function" | "calculation";
      source: string[];
      answers: Set<string>;
      ink: ReturnType<typeof boardInk>;
    }
  >();
  let previous = "";
  let disposed = false;
  let observedScene:
    | readonly import("@fcboard/element/types").FcboardElement[]
    | undefined;
  let observedButton: string | undefined;
  let selectedPen: ReturnType<typeof inkAssistMode>;
  const prepareSelectedPen = () => {
    const state = api.getAppState();
    const previousPen = selectedPen;
    selectedPen =
      state.activeTool.type === "freedraw"
        ? inkAssistMode(state.currentItemInkAssist)
        : undefined;
    if (selectedPen !== "text") {
      recentTextLine = undefined;
    }
    if (previousPen && previousPen !== selectedPen) {
      requests.flush(previousPen);
    }
    prepareInkAssist(selectedPen, "board");
  };
  let recognitionLocale = getLanguage().code;
  // A pause can produce an answer before the user finishes a longer chain.
  // Nearby continuation retires that answer and resubmits the complete source.
  const continueExpression = (
    stroke: import("@fcboard/element/types").FcboardFreeDrawElement,
  ) => {
    const mode = stroke.customData?.fcInk?.assist;
    if (
      stroke.customData?.fcGenerated ||
      (mode !== "calculation" && mode !== "function")
    ) {
      return;
    }
    for (const [signature, calculation] of provisionalResults) {
      if (
        calculation.mode !== stroke.customData?.fcInk?.assist ||
        calculation.source.includes(stroke.id) ||
        !extendsInkRequest(
          { ink: calculation.ink, mode: calculation.mode },
          boardInk([stroke]),
        )
      ) {
        continue;
      }
      const scene = api.getSceneElements();
      const source = scene.filter((item) =>
        calculation.source.includes(item.id),
      );
      if (selectionSignature(source) !== signature) {
        continue;
      }
      calculation.source.forEach((id) => seen.delete(id));
      failed.delete(`${signature}:`);
      previous = "";
    }
  };
  const refresh = (rescan = false) => {
    if (disposed) {
      return;
    }
    const state = api.getAppState();
    const modeChanged =
      selectedPen !==
      (state.activeTool.type === "freedraw"
        ? inkAssistMode(state.currentItemInkAssist)
        : undefined);
    if (modeChanged || recognitionLocale !== getLanguage().code) {
      prepareSelectedPen();
    }
    const nextLocale = getLanguage().code;
    const currentScene = api.getSceneElements();
    if (
      !rescan &&
      currentScene === observedScene &&
      !modeChanged &&
      state.cursorButton === observedButton &&
      recognitionLocale === nextLocale
    ) {
      return;
    }
    if (
      unobserveScene &&
      !insertionParts.size &&
      !requests.busy &&
      !provisionalResults.size &&
      ![...smartInk].some((id) => !seen.has(id))
    ) {
      observedScene = currentScene;
      observedButton = state.cursorButton;
      recognitionLocale = nextLocale;
      return;
    }
    if (currentScene !== observedScene || rescan) {
      const present = new Set(currentScene.map((element) => element.id));
      requests.prune(present);
      for (const [key, calculation] of provisionalResults) {
        if (calculation.source.some((id) => !present.has(id))) {
          provisionalResults.delete(key);
        }
      }
      for (const id of settled) {
        if (!present.has(id)) {
          settled.delete(id);
        }
      }
    }
    observedScene = currentScene;
    observedButton = state.cursorButton;
    if (
      recognitionLocale !== nextLocale ||
      classroomCommands.has("document.draw")
    ) {
      recognitionLocale = nextLocale;
      api.getSceneElements().forEach((element) => seen.add(element.id));
      requests.cancelAll();
      recentTextLine = undefined;
      onBusy(requests.busy);
      previous = "";
      return;
    }
    const pointerDown = state.cursorButton === "down";
    const committedOnly = pointerDown || state.activeTool.type !== "freedraw";
    const hasCompletedInk = [...settled].some((id) => !seen.has(id));
    if (committedOnly && !hasCompletedInk) {
      onBusy(requests.busy);
      previous = "";
      return;
    }
    const scene = api.getSceneElements();
    const targets = insertionWritingTargets(getWritingParts());
    const targetCache = new Map<string, typeof targets[number] | undefined>();
    let viewport: ReturnType<typeof contentViewport> | undefined;
    const targetFor = (element: typeof scene[number]) => {
      if (
        !targets.length ||
        element.type !== "freedraw" ||
        !element.points.length
      ) {
        return undefined;
      }
      if (targetCache.has(element.id)) {
        return targetCache.get(element.id);
      }
      const mode = inkAssistMode(element.customData?.fcInk?.assist);
      const target =
        !mode || mode === "text"
          ? insertionWritingForStroke(
              targets,
              boardInk([element])[0] || [],
              (viewport ??= contentViewport(api)),
              element.strokeWidth,
            )?.target
          : undefined;
      if (!mode && target?.insertion.kind !== "fourline") {
        return undefined;
      }
      targetCache.set(element.id, target);
      return target;
    };
    const contacts = [...writing.values()].map((stroke) => ({
      mode: inkAssistMode(stroke.customData?.fcInk?.assist) || "text",
      ink: boardInk([stroke]),
    }));
    const pending = scene.filter((element) => {
      if (
        element.type !== "freedraw" ||
        writing.has(element.id) ||
        seen.has(element.id) ||
        (committedOnly && !settled.has(element.id)) ||
        element.customData?.fcGenerated ||
        element.customData?.fcAngleTarget ||
        element.customData?.fcLanguage ||
        element.customData?.fcWrittenText
      ) {
        return false;
      }
      const mode = inkAssistMode(element.customData?.fcInk?.assist);
      if (!mode && !targetFor(element)) {
        seen.add(element.id);
        settled.delete(element.id);
        return false;
      }
      const nearby = contacts.filter(
        (contact) => contact.mode === (mode || "text"),
      );
      if (!nearby.length) {
        return true;
      }
      const ink = boardInk([element]);
      return !nearby.some((contact) =>
        extendsInkRequest({ ink, mode: contact.mode }, contact.ink),
      );
    });
    const last = pending
      .filter((element) => requests.available(element.id))
      .at(-1);
    if (!last) {
      return;
    }
    noteLocalInferenceActivity();
    const target = last ? targetFor(last) : undefined;
    const mode = target
      ? "text"
      : inkAssistMode(last.customData?.fcInk?.assist);
    let source = pending.filter((element) =>
      target
        ? targetFor(element)?.key === target.key
        : !targetFor(element) && element.customData?.fcInk?.assist === mode,
    );
    if (mode) {
      source = requests.source(source, mode, (element) => element.id, boardInk);
    }
    if (!target && mode === "shape") {
      const included = latestShapeInk(boardInk(source));
      source = source.filter((_, index) => included.has(index));
    }
    const signature = selectionSignature(source);
    const requestKey = `${signature}:${target?.stamp || ""}`;
    if (!mode || !signature || failed.has(requestKey)) {
      onBusy(requests.busy);
      previous = "";
      return;
    }
    if (requestKey === previous) {
      return;
    }
    previous = requestKey;
    const request = new AbortController();
    const sourceIds = new Set(source.map((element) => element.id));
    const current = () =>
      !request.signal.aborted &&
      !classroomCommands.has("document.draw") &&
      (!target ||
        insertionWritingTargets(boardWritingParts(api.getSceneElements())).some(
          (item) => item.key === target.key && item.stamp === target.stamp,
        )) &&
      selectionSignature(
        api.getSceneElements().filter((element) => sourceIds.has(element.id)),
      ) === signature;
    const sourceInk = boardInk(source);
    requests.reserve(
      request,
      source.map((element) => element.id),
      sourceInk,
      mode,
      current,
      mode === "language" ? retainLanguageInk() : undefined,
    );

    const scheduled =
      mode === "function" || mode === "calculation"
        ? performance.now()
        : undefined;
    requests.schedule(
      request,
      () => {
        requests.start(request);
        onBusy(true);
        void (async () => {
          if (mode === "shape") {
            const scene = api.getSceneElements();
            const elementsMap = new Map(scene.map((item) => [item.id, item]));
            const angle = recognizeAngleMark(
              sourceInk,
              scene.flatMap((element) =>
                element.type === "line" && element.points.length >= 4
                  ? [
                      {
                        id: element.id,
                        points: LinearElementEditor.getPointsGlobalCoordinates(
                          element,
                          elementsMap,
                        ).map(([x, y]): [number, number] => [x, y]),
                      },
                    ]
                  : [],
              ),
            );
            if (angle && current()) {
              const ids = new Set(source.map((item) => item.id));
              const parent = scene.find((item) => item.id === angle.target)!;
              const group = parent.groupIds.at(-1) || parent.id;
              api.updateScene({
                elements: [
                  ...scene.map((item) =>
                    item.id === parent.id || ids.has(item.id)
                      ? newElementWith(item, {
                          groupIds: [...new Set([...item.groupIds, group])],
                          ...(ids.has(item.id) && {
                            customData: {
                              ...item.customData,
                              fcAngleTarget: parent.id,
                            },
                          }),
                        })
                      : item,
                  ),
                  ...convertToFcboardElements([
                    {
                      ...angle.label,
                      strokeColor: source[0].strokeColor,
                      strokeWidth: source[0].strokeWidth,
                      groupIds: [group],
                      customData: { fcAngleTarget: parent.id },
                    },
                  ]),
                ],
                captureUpdate: CaptureUpdateAction.IMMEDIATELY,
              });
              source.forEach((item) => seen.add(item.id));
              return;
            }
          }
          if (mode === "magic") {
            const [left, top, right, bottom] = getCommonBounds(source);
            await insertMagicInk(
              api,
              boardInk(source),
              request.signal,
              {
                bounds: { left, top, right, bottom },
                replaceIds: source.map((element) => element.id),
                sourceSignature: signature,
                opacity: source[0].opacity,
              },
              current,
            );
            return;
          }
          const [leftEdge, , rightEdge] = getCommonBounds(source);
          const strokes = sourceInk;
          if (scheduled !== undefined) {
            recordMathPhase("pause", scheduled);
          }
          const result = await recognizeInkContent(
            mode,
            async () =>
              handwritingImage(
                strokes,
                mode === "calculation" ||
                  mode === "function" ||
                  mode === "language",
              ),
            strokes,
            request.signal,
            target?.insertion.kind === "fourline" &&
              currentSettings().inkLanguage !== "auto"
              ? currentSettings().inkLanguage
              : undefined,
            {
              width: Math.max(1, rightEdge - leftEdge),
              height: inkLineHeight(source),
            },
          );
          if (!current()) {
            return;
          }
          if (result.kind === "language") {
            const group = crypto.randomUUID();
            const metadata = {
              group,
              source: true,
              study: result.study,
              targetLanguage: result.targetLanguage,
              signature: languageInkSignature(boardInk(source)),
            };
            source.forEach((element) => seen.add(element.id));
            insertText(
              api,
              result.translation,
              undefined,
              { fcLanguage: { group, source: false } },
              source,
              "text",
              {
                keepOnBoard: true,
                mode: "below",
                sourceLines: result.text?.split("\n").length,
                sourceUpdates: source.map((element, index) => ({
                  id: element.id,
                  data: {
                    fcLanguage:
                      index === 0 ? metadata : { group, source: true },
                  },
                })),
              },
            );
            return;
          }
          if (result.kind === "function" || result.kind === "calculation") {
            const inserting = performance.now();
            if (result.kind === "function") {
              const graph = (await classroomCommands.execute({
                name: "math.plot",
                args: {
                  ...result.plot,
                  quiet: true,
                  sourceIds: source.map((element) => element.id),
                  sourceSignature: signature,
                  signal: request.signal,
                },
              })) as { ids?: string[] };
              if (!graph?.ids?.length) {
                throw new Error("Function graph was not inserted");
              }
              provisionalResults.set(signature, {
                mode: "function",
                source: source.map((element) => element.id),
                answers: new Set(graph.ids),
                ink: boardInk(source),
              });
            } else {
              const answers = insertText(
                api,
                calculationAnswerText(result),
                undefined,
                { fcSelectionSource: signature },
                source,
                currentSettings().answerStyle,
                {
                  keepOnBoard: true,
                  mode: result.layout?.mode || "inline",
                  sourceLines:
                    result.layout?.lines || result.text?.split("\n").length,
                },
              );
              if (
                !calculationInk(boardInk(source)).complete &&
                !/[=＝]\s*$/.test(result.text || "")
              ) {
                provisionalResults.set(signature, {
                  mode: "calculation",
                  source: source.map((element) => element.id),
                  answers: new Set(answers),
                  ink: boardInk(source),
                });
              }
            }
            source.forEach((element) => seen.add(element.id));
            recordMathPhase("insert", inserting);
            const replaced = new Set<string>();
            for (const [key, prior] of provisionalResults) {
              if (
                key !== signature &&
                prior.mode === mode &&
                prior.source.every((id) => sourceIds.has(id))
              ) {
                prior.answers.forEach((id) => replaced.add(id));
                provisionalResults.delete(key);
              }
            }
            if (replaced.size) {
              api.updateScene({
                elements: api
                  .getSceneElements()
                  .filter((item) => !replaced.has(item.id)),
                captureUpdate: CaptureUpdateAction.IMMEDIATELY,
              });
            }
            return;
          }
          const [left, top, right, bottom] = getCommonBounds(source);
          const style = {
            strokeColor: source[0].strokeColor,
            strokeWidth: source[0].strokeWidth,
            opacity: source[0].opacity,
            roughness: 0,
            customData: {
              fcRecognizedSource: source.map((element) => element.id),
            },
          };
          if (result.kind === "text") {
            if (target) {
              const ids = source.map((element) => element.id);
              const text = insertionWritingText(
                target,
                result.text,
                source[0].strokeColor,
                ids,
              );
              if (!text || text.type !== "text" || !current()) {
                return;
              }
              if (target.insertion.kind === "fourline") {
                ids.forEach((id) => seen.add(id));
                await renderInsertion(
                  api,
                  {
                    ...text.customData!.fcInsertion,
                    position: { x: target.x, y: target.y },
                    height: target.height,
                    text: text.originalText,
                    textColors: [source[0].strokeColor],
                  },
                  true,
                  { select: false, removeIds: ids, exact: true },
                );
                return;
              }
              const remove = new Set([
                ...ids,
                ...insertionWritingTextIds(
                  target,
                  boardWritingParts(api.getSceneElements()),
                ),
              ]);
              ids.forEach((id) => seen.add(id));
              api.updateScene({
                elements: [
                  ...api
                    .getSceneElements()
                    .filter((element) => !remove.has(element.id)),
                  ...convertToFcboardElements(
                    insertionLabelParts(
                      text,
                      text.customData?.fcInsertion?.textRuns?.[target.index],
                    ),
                    {
                      regenerateIds: false,
                    },
                  ),
                ],
                captureUpdate: CaptureUpdateAction.IMMEDIATELY,
              });
              return;
            }
            if (right <= left || bottom <= top) {
              return;
            }
            const singleLine =
              selectedPen === "text" && !result.text.includes("\n");
            const prior = singleLine ? recentTextLine : undefined;
            let continuation: FcboardTextElement[] = [];
            if (prior) {
              const [x, y, end, baseline] = prior.lastBounds;
              const adjacent =
                (left >= x && right > end) || (left < x && right <= end);
              if (
                adjacent &&
                top < baseline &&
                bottom > y &&
                extendsInkRequest(
                  {
                    ink: [
                      [
                        [x, y],
                        [end, baseline],
                      ],
                    ],
                    mode: "text",
                  },
                  sourceInk,
                )
              ) {
                const matched = api
                  .getSceneElements()
                  .flatMap((element) =>
                    element.type === "text" &&
                    element.strokeColor === source[0].strokeColor &&
                    element.opacity === source[0].opacity &&
                    prior.parts.get(element.id) === element.versionNonce
                      ? [element]
                      : [],
                  );
                if (matched.length === prior.parts.size) {
                  continuation = matched;
                }
              }
            }
            const ids = insertText(
              api,
              result.text,
              { x: left, y: top },
              style.customData,
              source,
              "text",
              {
                mode: "replace",
                fitInk: true,
                sourceLines: result.text.split("\n").length,
                matchFontOf: continuation,
              },
            );
            if (singleLine) {
              const lineIds = new Set([
                ...continuation.map(({ id }) => id),
                ...ids,
              ]);
              recentTextLine = {
                lastBounds: [left, top, right, bottom],
                parts: new Map(
                  api
                    .getSceneElements()
                    .filter((element) => lineIds.has(element.id))
                    .map(({ id, versionNonce }) => [id, versionNonce]),
                ),
              };
            } else {
              recentTextLine = undefined;
            }
            return;
          }
          const converted = result.sourceIndices
            ? result.sourceIndices.map((index) => source[index])
            : source;
          const ids = new Set(converted.map((element) => element.id));
          const shapes: FcboardElementSkeleton[] = recognizedShapeParts(
            result,
            boardInk(converted),
          ).map((shape) => ({
            ...shape,
            ...style,
            customData: { ...style.customData, fcRecognizedSource: [...ids] },
          }));

          if (!current()) {
            return;
          }
          api.updateScene({
            elements: [
              ...api
                .getSceneElements()
                .filter((element) => !ids.has(element.id)),
              ...convertToFcboardElements(shapes),
            ],
            captureUpdate: CaptureUpdateAction.IMMEDIATELY,
          });
        })()
          .catch((failure) => {
            if (!request.signal.aborted) {
              failed.add(requestKey);
              if (failed.size > 100) {
                failed.delete(failed.values().next().value!);
              }
              if (
                !target &&
                !(
                  failure instanceof DOMException &&
                  failure.name === "AbortError"
                ) &&
                !(
                  failure instanceof Error &&
                  failure.message === "Shape incomplete"
                )
              ) {
                const engineFailed =
                  typeof failure === "object" &&
                  failure !== null &&
                  "code" in failure &&
                  typeof failure.code === "string" &&
                  [
                    "NATIVE_INFERENCE_FAILED",
                    "NATIVE_INFERENCE_PROCESS_LOST",
                    "NATIVE_INFERENCE_TIMEOUT",
                    "HANDWRITING_INFERENCE_FAILED",
                  ].includes(failure.code);
                // An unfinished expression stays editable and will be retried on the next stroke.
                if (
                  engineFailed ||
                  (mode !== "function" && mode !== "calculation")
                ) {
                  onError(failure);
                }
              }
            }
          })
          .finally(() => {
            requests.finish(request, failed.has(requestKey));
            onBusy(requests.busy);
          });
      },
      inkRecognitionDelay(mode, sourceInk),
    );
    // A batched native/multi-writer scene can contain several completed regions.
    // Reserve all independent work now; no region waits for another model to end.
    if (pending.some((element) => requests.available(element.id))) {
      queueMicrotask(() => refresh(true));
    }
  };
  prepareSelectedPen();
  window.addEventListener(SETTINGS_CHANGED, prepareSelectedPen);
  const stop = api.onChange(() => refresh());
  const tables = new LiveTableWriting(api, getWritingParts);
  const erasureCommit = api.onErasureCommit?.((before) => {
    const current = api.getSceneElementsIncludingDeleted();
    const next = shrinkBoardErasure(before, current);
    if (next !== current) {
      api.updateScene({ elements: next });
    }
  });
  const inkProgress = api.onInkProgress?.((stroke, phase) => {
    if (
      unobserveScene &&
      !insertionParts.size &&
      !writing.has(stroke.id) &&
      !inkAssistMode(stroke.customData?.fcInk?.assist)
    ) {
      return;
    }
    if (phase === "start" || phase === "update") {
      writing.set(stroke.id, stroke);
      continueExpression(stroke);
      const mode = inkAssistMode(stroke.customData?.fcInk?.assist);
      if (mode) {
        if (phase === "start") {
          prepareSelectedPen();
        }
        noteLocalInferenceActivity();
        requests.revise(() => boardInk([stroke]), mode);
      }
      previous = "";
      onBusy(requests.busy);
    } else {
      writing.delete(stroke.id);
      if (phase === "settled") {
        queueMicrotask(() => refresh(true));
      }
    }
    if (!classroomCommands.has("document.draw")) {
      tables.progress(stroke, phase);
    }
  });
  const inkCommit = api.onInkCommit?.((stroke) => {
    if (classroomCommands.has("document.draw")) {
      return;
    }
    if (
      unobserveScene &&
      !insertionParts.size &&
      !inkAssistMode(stroke.customData?.fcInk?.assist)
    ) {
      seen.add(stroke.id);
      return;
    }
    continueExpression(stroke);
    settled.add(stroke.id);
    queueMicrotask(() => refresh(true));
    tables.commit(stroke);
    if (
      !stroke.customData?.fcInsertion &&
      !stroke.customData?.fcGenerated &&
      (!stroke.customData?.fcInk?.assist ||
        stroke.customData.fcInk.assist === "text")
    ) {
      const scene = api.getSceneElements();
      const hit = insertionWritingForStroke(
        insertionWritingTargets(getWritingParts()),
        boardInk([stroke])[0] || [],
        contentViewport(api),
        stroke.strokeWidth,
      );
      if (hit) {
        const { target, height } = hit;
        const elements = scene.map((element) =>
          element.id === stroke.id
            ? newElementWith(element, {
                groupIds: [
                  ...new Set([...stroke.groupIds, target.insertion.id]),
                ],
                customData: {
                  ...stroke.customData,
                  fcInsertion: {
                    ...target.insertion,
                    inkCell: target.index,
                    origin: { x: stroke.x, y: stroke.y },
                  },
                },
              })
            : element,
        );
        const object =
          height > target.height
            ? readSceneInsertions(
                scene.filter(
                  (element) =>
                    element.customData?.fcInsertion?.id === target.insertion.id,
                ),
              )[0]
            : undefined;
        if (object) {
          void renderInsertion(
            api,
            growWritingInsertionHeight(object, target.index, height),
            false,
            {
              select: false,
              exact: true,
              preview: true,
              sourceScene: elements,
            },
          ).catch(onError);
        } else {
          api.updateScene({
            elements,
            captureUpdate: CaptureUpdateAction.EVENTUALLY,
          });
        }
      }
    }
    if (
      api.getSceneElements().find((item) => item.id === stroke.id)?.customData
        ?.fcInsertion?.kind === "table"
    ) {
      seen.add(stroke.id);
    }
  });
  const invalidate = classroomCommands.onInvalidate(() => {
    provisionalResults.clear();
    recentTextLine = undefined;
    settled.clear();
    writing.clear();
    requests.cancelAll();
    onBusy(false);
  });
  let board =
    (classroomCommands.read("boards") as { active?: string } | undefined)
      ?.active || "";
  const boards = classroomCommands.watch("boards", () => {
    const active =
      (classroomCommands.read("boards") as { active?: string } | undefined)
        ?.active || "";
    if (active !== board) {
      board = active;
      provisionalResults.clear();
      recentTextLine = undefined;
      settled.clear();
      writing.clear();
      requests.cancelAll();
      onBusy(requests.busy);
      api.getSceneElements().forEach((element) => seen.add(element.id));
    }
  });
  const command = classroomCommands.register(
    "canvas.inkAssist",
    "Choose the text/shape/magic/function/calculation/language pen: args.mode=text|shape|magic|function|calculation|language|off. Recognize after pen release; keep original ink on failure.",
    (args) => {
      if (
        ![
          "text",
          "shape",
          "magic",
          "function",
          "calculation",
          "language",
          "off",
        ].includes(String(args.mode))
      ) {
        throw new Error(t("fcboard.unknown_smart_pen_type"));
      }
      if (!inkAssistCanStart(String(args.mode))) {
        throw new Error(t("fcboard.enter_the_key_in_the_api_key_field"));
      }
      api.updateScene({
        appState: {
          currentItemInkAssist:
            args.mode === "off"
              ? undefined
              : (args.mode as
                  | "text"
                  | "shape"
                  | "magic"
                  | "function"
                  | "calculation"
                  | "language"),
          currentItemPenMode: "hard",
          multiStroke: false,
        },
      });
      if (classroomCommands.has("document.tool")) {
        void classroomCommands.execute({
          name: "document.tool",
          args: { tool: "freedraw" },
        });
      } else {
        api.setActiveTool({ type: "freedraw" });
      }
    },
  );
  return () => {
    disposed = true;
    window.removeEventListener(SETTINGS_CHANGED, prepareSelectedPen);
    prepareInkAssist(undefined, "board");
    requests.cancelAll();
    stop();
    unobserveScene?.();
    erasureCommit?.();
    inkCommit?.();
    inkProgress?.();
    tables.clear();
    invalidate();
    boards();
    command();
  };
};
