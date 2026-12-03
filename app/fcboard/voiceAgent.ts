import { agentContext } from "./agent";
import { appScreenPolicy } from "./appScreen";
import { visualMessage } from "./ai";
import {
  classroomCommands,
  directCommand,
  executeBoardCommand,
  explicitBoardOperation,
  verifyBoardCommandResult,
} from "./commands";
import { agentResponsesEndpoint, runResponsesAgent } from "./responsesAgent";
import { currentSettings, defaults, ARK_VISION_MODEL } from "./settings";
import { voiceBoardCommand } from "./boardAgents";
import { localMathIntent } from "./intent";
import {
  boardObservationAfterTools,
  boardObservationState,
  boardSurfaceState,
  boardViewContext,
  observeBoard,
} from "./boardObservation";

import type { BoardTaskOutcome } from "./boardAgents";
import type { Message } from "./ai";
import type { Command } from "./commands";

/** Capture during speech. Discard a frame when the board changed before dispatch. */
export const prepareVoiceView = (signal: AbortSignal) => {
  const revision = classroomCommands.revision;
  const surface = boardSurfaceState(boardObservationState());
  const current = () =>
    !signal.aborted && revision === classroomCommands.revision;
  const frame = observeBoard(signal, current).catch(() => undefined);
  return async () => {
    const view = await frame;
    return current() && surface === boardSurfaceState(boardObservationState())
      ? view
      : undefined;
  };
};

/** ASR-only providers use the same model-directed tool registry as live speech. */
export const runVoiceAgent = async (
  text: string,
  history: Message[],
  signal: AbortSignal,
  taskSignal: AbortSignal = signal,
  onTextPreview?: (text: string) => void,
  onTaskResultRead?: (id: string) => void,
  liveDialogue = false,
  onReceipt?: (outcome: BoardTaskOutcome) => void,
  preparedView?: ReturnType<typeof prepareVoiceView>,
  callId?: string,
): Promise<string | undefined> => {
  const configured = currentSettings();
  const shortcut =
    configured.speech !== "local" &&
    directCommand(text, configured.speech === "cloud");
  const executeDirect = async (command: Command) => {
    const result = verifyBoardCommandResult(
      command,
      await executeBoardCommand(
        command,
        command.name === "agent.start" ? taskSignal : signal,
      ),
    );
    if (
      liveDialogue &&
      result != null &&
      command.name !== "agent.start" &&
      !command.name.startsWith("voice.")
    ) {
      onReceipt?.({
        id: crypto.randomUUID(),
        goal: text,
        receipts: [{ name: command.name, result }],
      });
    }
  };
  if (shortcut) {
    await executeDirect(voiceBoardCommand(shortcut, text));
    return;
  }
  const requireMutation =
    configured.speech === "cloud" && explicitBoardOperation(text);
  const math = configured.speech === "cloud" ? localMathIntent(text) : null;
  if (math && (math.action === "calculate" || requireMutation)) {
    const { action, ...args } = math;
    const command = { name: `math.${action}`, args };
    await executeDirect(command);
    return;
  }
  const endpoint = agentResponsesEndpoint(configured.endpoint);
  const useVision = !!configured.apiKey.trim();
  const revision = classroomCommands.revision;
  const current = () =>
    useVision ? classroomCommands.isCurrent(revision, signal) : !signal.aborted;
  const assertCurrent = () => {
    signal.throwIfAborted();
    if (!current()) {
      throw new DOMException("Voice surface changed", "AbortError");
    }
  };
  const visible = useVision
    ? (preparedView && (await preparedView())) ??
      (await observeBoard(signal, current))
    : undefined;
  assertCurrent();
  const initialState = useVision
    ? boardObservationState()
    : {
        canvas: classroomCommands.read("canvas"),
        tasks: classroomCommands.read("agents"),
      };
  const observeAfterTools = useVision
    ? boardObservationAfterTools(visible, signal, current)
    : undefined;
  const textModel = configured.textModel || configured.model;
  const visionModel =
    configured.ocrModel ||
    (endpoint &&
    new URL(endpoint).hostname === "ark.cn-beijing.volces.com" &&
    configured.model === defaults.model
      ? ARK_VISION_MODEL
      : configured.model);
  const settings = {
    ...configured,
    model: useVision ? visionModel : textModel,
  };
  const allowed = (name: string) =>
    !["agent.say", "agent.checkpoint"].includes(name) &&
    (configured.speech !== "cloud" ||
      !["record.start", "voice.speak", "voice.toggle"].includes(name));
  const dispatch = async (command: Command, owner?: AbortSignal) => {
    const routed = voiceBoardCommand(command, text);
    const result = await executeBoardCommand(
      routed,
      routed.name === "agent.start" ? taskSignal : owner,
    );
    if (routed.name === "agent.wait" && typeof routed.args?.id === "string") {
      onTaskResultRead?.(routed.args.id);
    }
    return useVision ? verifyBoardCommandResult(routed, result) : result;
  };
  const messages: Message[] = [
    {
      role: "system",
      content: `You are a continuously conversational whiteboard assistant. Your answer is the source of both subtitles and spoken dialogue. For corrections update the previously written object by its observed ID; never insert another title over it. Keep distinct new drawings in separate free areas. Use occurrence=2 only for a second identical operation explicitly requested by the user. Interpret the complete request, conversation and actual board in any language. Decide whether to answer, use tools or start independent background agents without a fixed keyword workflow. Keep talking while tasks run, and forward corrections with agent.update. Reply naturally with the requested conversation or explanation. When the conversation calls for a result, state what actually happened using the tool receipt. Keep task status bookkeeping internal and avoid scripted announcements. Follow actual results, never guess IDs or repeat completed operations. ${
        useVision
          ? `Use the current screenshot as evidence and scene data for IDs and coordinates. A screenshot with imageViewport matches the writable viewport, with its top-left at (0,0) and bottom-right at (1000,1000) in viewport mode. For explicitly given board coordinates use scene mode. When a screenshot has no imageViewport, use observed object bounds for coordinates. Observe again or explain what is missing if the view is absent or unreadable. Open files by actual name or use the real file picker and inspect the loaded page. Write ordinary words immediately with canvas.text; draw simple editable geometry immediately with canvas.ink. Delegate complex editable artwork and connected diagrams to pen.generate, whose streaming pen agent emits complete named-part batches. Use image.generate only for requested raster illustrations. Native shapes/3D objects use shapes.insert or tools.insert and their returned widget IDs. Interactive visualizations and teaching resources use the live resource tools; discover their actual schemas instead of inventing per-topic workflows. Read actual IDs and bounds to move, resize, style, order or erase objects. Use canvas.style target=pen for future pen settings and target=selection for object edits. Discover unfamiliar component actions with agent.tools. ${appScreenPolicy} Keep drawings at a sensible scale inside the observed viewport. Use record.open and let the user start the microphone. Delegate independent research or generation work. Execute dependent controls and edits in order. Never report a running task or a picker awaiting user input as complete.`
          : ""
      }${
        useVision
          ? "Use actual operation tools for every requested action. Respond in natural text for a requested reply or explanation. If a dependent action needs the result of a background task, use agent.wait with its actual ID in this turn; don't wait for independent work to answer a separate question."
          : "Use the supplied tools; ordinary conversation may be answered directly without changing the board."
      }\n${classroomCommands
        .describe()
        .split("\n")
        .filter((line) => allowed(line.split(":")[0]))
        .join("\n")}`,
    },
    ...history,
    visualMessage(
      `${text}\n${agentContext({
        ...initialState,
        visible: boardViewContext(visible),
      })}`,
      visible?.image,
    ),
  ];
  const result = await runResponsesAgent({
    endpoint,
    settings,
    messages,
    signal,
    current,
    allowed,
    observeAfterTools,
    verifyToolFailures: useVision,
    requireActions: false,
    answerTool: useVision,
    requireMutation,
    userRequest: text,
    callId,
    onTextPreview,
    responseLanguage: "input",
    dispatch,
  });
  assertCurrent();
  return result.summary;
};
