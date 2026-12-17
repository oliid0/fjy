import timerVocabulary from "@fcboard/fcboard/locales/data/voice-timer-intents.json";
import voiceVocabulary from "@fcboard/fcboard/locales/data/voiceCommands.json";
import { t } from "@fcboard/fcboard/i18n";

export type Command = { name: string; args?: Record<string, unknown> };
type Handler = (args: Record<string, unknown>) => unknown | Promise<unknown>;
export type CommandContract = {
  parameters?: Record<string, unknown>;
  returns?: string;
};

/** One route for touch controls, voice and model tools. Components own their actions. */
export class CommandRouter {
  private commands = new Map<
    string,
    { description: string; handler: Handler; contract?: CommandContract }
  >();
  private contexts = new Map<string, () => unknown>();
  private contextListeners = new Map<string, Set<() => void>>();
  private invalidations = new Set<(source?: AbortSignal) => void>();
  private transitions = new WeakMap<
    AbortSignal,
    { start: number; latest: number }
  >();
  private owners = new WeakMap<AbortSignal, AbortSignal>();
  revision = 0;
  private activeInteraction?: AbortSignal;
  private pointerInteraction?: { source: AbortSignal };
  get interactionSource() {
    return this.activeInteraction ?? this.pointerInteraction?.source;
  }
  /** A verified native pointer event carries ownership through its DOM handlers. */
  inheritPointerInteraction(source?: AbortSignal) {
    if (!source || source.aborted) {
      return;
    }
    const interaction = { source };
    this.pointerInteraction = interaction;
    queueMicrotask(() => {
      if (this.pointerInteraction === interaction) {
        this.pointerInteraction = undefined;
      }
    });
  }
  /** Internal request scopes explicitly register their parent; model data cannot claim an owner. */
  registerOwner(child: AbortSignal, parent?: AbortSignal) {
    if (!parent || child === parent || child.aborted || parent.aborted) {
      return () => {};
    }
    if (this.owners.has(child) || this.isOwnedBy(parent, child)) {
      throw new Error("COMMAND_OWNER_CONFLICT");
    }
    this.owners.set(child, parent);
    const release = () => {
      if (this.owners.get(child) === parent) {
        this.owners.delete(child);
      }
      child.removeEventListener("abort", release);
      parent.removeEventListener("abort", release);
    };
    child.addEventListener("abort", release, { once: true });
    parent.addEventListener("abort", release, { once: true });
    return release;
  }
  isOwnedBy(source?: AbortSignal, owner?: AbortSignal): boolean {
    if (!source || !owner || owner.aborted) {
      return false;
    }
    for (
      let current: AbortSignal | undefined = source;
      current;
      current = this.owners.get(current)
    ) {
      if (current.aborted) {
        return false;
      }
      if (current === owner) {
        return true;
      }
    }
    return false;
  }
  /** Only synchronous events from this command inherit its exact owner. */
  withInteraction<T>(source: AbortSignal | undefined, dispatch: () => T): T {
    const previous = this.activeInteraction;
    this.activeInteraction = source;
    try {
      return dispatch();
    } finally {
      this.activeInteraction = previous;
    }
  }

  register(
    name: string,
    description: string,
    handler: Handler,
    contract?: CommandContract,
  ) {
    const entry = { description, handler, contract };
    this.commands.set(name, entry);
    return () => {
      if (this.commands.get(name) === entry) {
        this.commands.delete(name);
      }
    };
  }
  context(name: string, read: () => unknown) {
    this.contexts.set(name, read);
    this.changed(name);
    return () => {
      if (this.contexts.get(name) === read) {
        this.contexts.delete(name);
        this.changed(name);
      }
    };
  }
  changed(name: string) {
    this.contextListeners.get(name)?.forEach((listener) => listener());
  }
  watch(name: string, listener: () => void) {
    const listeners = this.contextListeners.get(name) || new Set<() => void>();
    this.contextListeners.set(name, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }
  describe() {
    return Array.from(
      new Map(
        Array.from(this.commands).filter(
          ([, value]) => value.description !== "@internal",
        ),
      ),
      ([name, value]) => `${name}: ${value.description}`,
    ).join("\n");
  }
  definitions() {
    return Array.from(this.commands)
      .filter(([, value]) => value.description !== "@internal")
      .map(([name, value]) => ({
        name,
        description: value.description,
        ...value.contract,
      }));
  }
  touch(source?: AbortSignal) {
    source?.throwIfAborted();
    const before = this.revision;
    this.revision++;
    for (
      let current = source;
      current && !current.aborted;
      current = this.owners.get(current)
    ) {
      const previous = this.transitions.get(current);
      this.transitions.set(current, {
        start: previous?.latest === before ? previous.start : before,
        latest: this.revision,
      });
    }
  }
  isExpectedTransition(source?: AbortSignal) {
    return (
      !!source &&
      !source.aborted &&
      this.transitions.get(source)?.latest === this.revision
    );
  }
  isCurrent(revision: number, source?: AbortSignal) {
    if (source?.aborted) {
      return false;
    }
    const transition = source && this.transitions.get(source);
    return (
      revision === this.revision ||
      (transition?.start === revision && transition.latest === this.revision)
    );
  }
  has(name: string) {
    return this.commands.has(name);
  }
  isPublic(name: string) {
    const entry = this.commands.get(name);
    return !!entry && entry.description !== "@internal";
  }
  snapshot() {
    return Object.fromEntries(
      Array.from(this.contexts, ([name, read]) => [name, read()]),
    );
  }
  read(name: string) {
    return this.contexts.get(name)?.();
  }
  async execute(command: Command) {
    const entry = this.commands.get(command.name);
    if (!entry) {
      throw new Error(
        t("fcboard.command_unavailable_command", { command: command.name }),
      );
    }
    return entry.handler(command.args || {});
  }
  invalidate(source?: AbortSignal) {
    this.touch(source);
    this.invalidations.forEach((listener) => listener(source));
  }
  onInvalidate(listener: (source?: AbortSignal) => void) {
    this.invalidations.add(listener);
    return () => {
      this.invalidations.delete(listener);
    };
  }
}

export const classroomCommands = new CommandRouter();

const cancellable = new Set([
  "pen.generate",
  "system.intent",
  "agent.start",
  "agent.say",
  "agent.update",
  "agent.wait",
  "quiz.generate",
  "canvas.snapshot",
  "canvas.summary",
  "collaboration.start",
  "canvas.text",
  "canvas.configure",
  "canvas.tool",
  "canvas.ink",
  "canvas.animate",
  "resources.use",
  "resources.generate",
  "resources.prepare",
  "resources.inspect",
  "resources.interact",
  "canvas.resource",
  "voice.speak",
  "math.evaluate",
  "language.translate",
  "language.card",
  "tools.configure",
  "files.open",
  "document.next",
  "document.previous",
  "document.page",
  "document.close",
  "board.new",
  "board.switch",
  "board.discard",
  "board.open",
  "math.calculate",
  "math.plot",
  "insert.object",
  "insert.open",
  "insert.configure",
  "mail.action",
  "signal.action",
  "web.open",
  "web.action",
  "tools.insert",
  "shapes.insert",
  "ui.inspect",
  "ui.interact",
  "record.start",
  "record.stop",
  "record.pause",
  "record.resume",
]);
export const isCancellableBoardCommand = (name: string) =>
  cancellable.has(name);

/** Voice and lesson tools share cancellation and the same component-owned handlers. */
export const executeBoardCommand = (command: Command, signal?: AbortSignal) => {
  signal?.throwIfAborted();
  let routed =
    signal && isCancellableBoardCommand(command.name)
      ? { ...command, args: { ...command.args, signal } }
      : command;
  if (signal && routed === command) {
    // New public tools receive task ownership without adding a name to a list.
    // Keep metadata out of argument enumeration used by existing validators.
    routed = {
      ...command,
      args: Object.defineProperty({ ...command.args }, "signal", {
        value: signal,
        enumerable: false,
      }),
    };
  }
  if (!signal) {
    return classroomCommands.execute(routed);
  }
  return new Promise<unknown>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(new DOMException("Board operation cancelled", "AbortError"));
    };
    signal.addEventListener("abort", abort, { once: true });
    classroomCommands.execute(routed).then(
      (result) => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) {
          abort();
        } else {
          resolve(result);
        }
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
};

/** Some controls report their terminal state without throwing for manual callers. */
export const verifyBoardCommandResult = (command: Command, result: unknown) => {
  const receipt = result as
    | {
        cancelled?: boolean;
        changed?: boolean;
        boundary?: string;
        phase?: string;
        error?: Parameters<typeof t>[0];
        ok?: boolean;
        state?: string;
      }
    | undefined;
  if (receipt?.cancelled === true) {
    throw new DOMException("Board operation cancelled", "AbortError");
  }
  if (receipt?.ok === false || receipt?.state === "failed") {
    throw new Error(
      String(receipt.error || t("fcboard.invalid_ai_follow_up_action")),
    );
  }
  if (
    ["board.step", "document.next", "document.previous"].includes(
      command.name,
    ) &&
    receipt?.changed === false
  ) {
    throw new Error(
      t(
        receipt.boundary === "last"
          ? "fcboard.last_page_reached"
          : receipt.boundary === "first"
          ? "fcboard.first_page_reached"
          : "fcboard.command_unavailable_command",
        { command: command.name },
      ),
    );
  }
  if (command.name === "projection.start" && receipt?.phase === "error") {
    throw new Error(t(receipt.error || "projection.connectionError"));
  }
  return result;
};

/** Validate the entire target set before an agent command changes any object. */
export const commandObjectIds = (
  input: unknown,
  objects: readonly { id: string; isDeleted?: boolean }[],
  allowEmpty = false,
) => {
  if (
    !Array.isArray(input) ||
    input.length > 3000 ||
    !input.every((id) => typeof id === "string" && id.length > 0)
  ) {
    throw new Error(t("fcboard.invalid_selection_format"));
  }
  if (!allowEmpty && !input.length) {
    throw new Error(t("fcboard.select_an_object_first"));
  }
  const available = new Set(
    objects.filter((object) => !object.isDeleted).map((object) => object.id),
  );
  const missing = input.filter((id) => !available.has(id));
  if (missing.length) {
    throw new Error(
      t("fcboard.objects_are_missing_or_deleted_ids", {
        ids: missing.slice(0, 10).join(", "),
      }),
    );
  }
  return new Set<string>(input);
};

type VoiceRule = {
  patterns: string[];
  compact: boolean;
  rejectCompound?: boolean;
  command?: Command;
  kind?: string;
};
const voiceRules = (voiceVocabulary.rules as VoiceRule[]).map((rule) => ({
  ...rule,
  patterns: rule.patterns.map((pattern) => new RegExp(pattern, "i")),
}));
const compoundRequests = voiceVocabulary.compound.map(
  (pattern) => new RegExp(pattern, "i"),
);
const operationRequests = voiceVocabulary.operation.map(
  (pattern) => new RegExp(pattern, "i"),
);
export const explicitBoardOperation = (text: string) =>
  operationRequests.some((pattern) => pattern.test(text.trim()));
const voiceWord = (word: string) =>
  (voiceVocabulary.words as Record<string, string>)[word.toLowerCase()];
const voiceNumber = (value: string) =>
  /^\d+$/.test(value)
    ? Number(value)
    : (voiceVocabulary.numbers as Record<string, number>)[value.toLowerCase()];

const { speechWords, patterns } = voiceVocabulary;
const speechPatterns = {
  timerTens: new RegExp(patterns.timerTens, "iu"),
  timerPrefix: new RegExp(patterns.timerPrefix, "iu"),
  intentPrefix: new RegExp(patterns.intentPrefix, "iu"),
  alarm: new RegExp(patterns.alarm, "iu"),
  minutes: new RegExp(patterns.minutes, "iu"),
  pm: new RegExp(patterns.pm, "iu"),
  note: new RegExp(patterns.note, "iu"),
  title: new RegExp(patterns.title, "iu"),
  emptyTitle: new RegExp(patterns.emptyTitle, "iu"),
  two: new RegExp(patterns.two, "gu"),
  zero: new RegExp(patterns.zero, "gu"),
  deviceTimer: new RegExp(patterns.deviceTimer, "iu"),
  timerName: new RegExp(patterns.timerName, "iu"),
};
const timerPatterns = new Map<string, RegExp>();
const englishTimerUnits = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const englishTimerTens = [
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
];
const timerAmount = (input?: string) => {
  if (!input) {
    return 0;
  }
  if (/^\d+$/.test(input)) {
    return Number(input);
  }
  const { digits } = speechWords;
  const value = input
    .toLowerCase()
    .replace(speechPatterns.two, digits[2])
    .replace(speechPatterns.zero, digits[0]);
  const chinese = value.match(speechPatterns.timerTens);
  if (chinese) {
    return (
      (chinese[1] ? digits.indexOf(chinese[1]) : 1) * 10 +
      (chinese[2] ? digits.indexOf(chinese[2]) : 0)
    );
  }
  if (value === speechWords.hundred) {
    return 100;
  }
  if ([...value].every((digit) => digits.includes(digit))) {
    return Number([...value].map((digit) => digits.indexOf(digit)).join(""));
  }
  const [first, last = "zero"] = value.split(/[ -]/);
  const tens = englishTimerTens.indexOf(first);
  return tens >= 0
    ? (tens + 2) * 10 + englishTimerUnits.indexOf(last)
    : englishTimerUnits.indexOf(first);
};
const timerCommand = (text: string): Command | null => {
  const input = text
    .normalize("NFKC")
    .replace(speechPatterns.timerPrefix, "")
    .replace(/[.!?。！？]+$/u, "")
    .trim();
  for (const { action, pattern } of timerVocabulary.intents) {
    let expression = timerPatterns.get(pattern);
    if (!expression) {
      expression = new RegExp(pattern, "iu");
      timerPatterns.set(pattern, expression);
    }
    const match = input.match(expression);
    if (!match) {
      continue;
    }
    const { hours, minutes, seconds, half } = match.groups || {};
    const args: Record<string, unknown> = { action };
    if (hours || minutes || seconds || half) {
      const amounts = [
        timerAmount(hours),
        timerAmount(minutes),
        timerAmount(seconds),
      ];
      if (amounts.some((amount) => amount < 0)) {
        return null;
      }
      const duration =
        amounts[0] * 3600 + amounts[1] * 60 + amounts[2] + (half ? 1800 : 0);
      if (duration < 1 || duration > 359999) {
        return null;
      }
      args.seconds = duration;
    }
    return { name: "tools.timer", args };
  }
  return null;
};

/** Localized exact labels and unambiguous speech shortcuts share the component routes. */
export const directCommand = (text: string): Command | null => {
  const request = text.trim();
  if (classroomCommands.has("system.intent")) {
    const phrase = request
      .normalize("NFKC")
      .replace(speechPatterns.intentPrefix, "")
      .replace(/[。！？!]+$/u, "");
    const alarm = phrase.match(speechPatterns.alarm);
    if (alarm) {
      const [, period, hours, minutes] = alarm;
      let hour = timerAmount(hours);
      const minute =
        minutes === speechWords.half
          ? 30
          : timerAmount(minutes?.replace(speechPatterns.minutes, ""));
      if (
        hour >= 0 &&
        hour < 24 &&
        minute >= 0 &&
        minute < 60 &&
        (!period || (hour > 0 && hour <= 12))
      ) {
        if (period) {
          hour = (hour % 12) + (speechPatterns.pm.test(period) ? 12 : 0);
        }
        return { name: "system.intent", args: { kind: "alarm", hour, minute } };
      }
    }
    if (speechPatterns.deviceTimer.test(phrase)) {
      const seconds = timerCommand(
        phrase
          .replace(speechPatterns.timerName, speechWords.timer)
          .replace(speechWords.device, ""),
      )?.args?.seconds;
      if (typeof seconds === "number" && seconds <= 86400) {
        return { name: "system.intent", args: { kind: "timer", seconds } };
      }
    }
    const note = phrase.match(speechPatterns.note);
    if (note && !compoundRequests.some((pattern) => pattern.test(phrase))) {
      return {
        name: "system.intent",
        args: { kind: "note", message: note[1] },
      };
    }
  }
  const timer = timerCommand(request);
  if (timer) {
    return timer;
  }
  const compact = request.replace(/[，。！!？?\s]/g, "");
  for (const rule of voiceRules) {
    const input = rule.compact ? compact : request;
    const match = rule.patterns
      .map((pattern) => input.match(pattern))
      .find(Boolean);
    if (
      !match ||
      ((rule.rejectCompound || rule.kind === "write") &&
        compoundRequests.some((pattern) => pattern.test(request)))
    ) {
      continue;
    }
    if (rule.command) {
      return {
        ...rule.command,
        ...(rule.command.args ? { args: { ...rule.command.args } } : {}),
      };
    }
    const value = match[1]?.trim() || "";
    switch (rule.kind) {
      case "correction": {
        const prefix = request.slice(0, request.lastIndexOf(match[1] || ""));
        const title = speechPatterns.title.test(prefix);
        const target = title ? "canvas.recentTitle" : "canvas.recentWriting";
        if (
          value &&
          classroomCommands.read(target) &&
          !compoundRequests.some((pattern) => pattern.test(request))
        ) {
          return {
            name: "canvas.text",
            args: {
              text: value,
              replaceRecent: true,
              avoidOverlap: true,
              ...(title ? { role: "title" } : {}),
            },
          };
        }
        return null;
      }
      case "title":
      case "write":
        if (rule.kind === "write" && speechPatterns.emptyTitle.test(value)) {
          return null;
        }
        if (value) {
          return {
            name: "canvas.text",
            args: {
              text: value,
              presentation: "handwritten",
              placement: "center",
              ...(rule.kind === "title"
                ? { role: "title", sourceIds: [] }
                : {}),
            },
          };
        }
        break;
      case "file":
        if (value) {
          return { name: "files.open", args: { name: value } };
        }
        break;
      case "resource":
        return { name: "resources.generate", args: { prompt: request } };
      case "pen":
        return { name: "canvas.style", args: { pen: voiceWord(value) } };
      case "gizmo":
        return { name: "tools.insert", args: { kind: voiceWord(value) } };
      case "eraser":
        return {
          name: "canvas.tool",
          args: {
            tool: "eraser",
            ...(value
              ? {
                  eraserMode: voiceVocabulary.objectEraser.includes(value)
                    ? "object"
                    : "stroke",
                }
              : {}),
          },
        };
      case "table": {
        const rows = voiceNumber(match[1]);
        const columns = voiceNumber(match[2]);
        if (rows >= 1 && rows <= 12 && columns >= 1 && columns <= 12) {
          return {
            name: "insert.object",
            args: { kind: "table", rows, columns },
          };
        }
        return null;
      }
    }
  }
  const labels = [
    ["language_pen", "language"],
    ["function_pen", "function"],
    ["calculation_pen", "calculation"],
    ["magic_pen", "magic"],
    ["rainbow_pen", "rainbow"],
    ["text_pen", "text"],
    ["shape_pen", "shape"],
  ] as const;
  for (const [label, pen] of labels) {
    if (
      request.toLocaleLowerCase() === t(`fcboard.${label}`).toLocaleLowerCase()
    ) {
      return { name: "canvas.style", args: { pen } };
    }
  }
  return null;
};
