import type { BoardTaskOutcome } from "./boardAgents";

/** Task completion can request a conversational turn when the session is idle. */
export const createVoiceTaskResults = (options: {
  canSpeak: () => boolean;
  respond: (
    outcomes: BoardTaskOutcome[],
    signal: AbortSignal,
  ) => Promise<string | undefined>;
  speak: (
    text: string,
    signal: AbortSignal,
    claim: () => boolean,
  ) => Promise<void>;
  onError: (failure: unknown) => void;
  quietMs: number;
}) => {
  const pending = new Map<string, BoardTaskOutcome>();
  const stages = new Map<string, string>();
  const hasWork = () => pending.size > 0 || stages.size > 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt:
    | { request: AbortController; claimed: boolean; ids: Set<string> }
    | undefined;
  let quietAfter = 0;

  const wake = () => {
    clearTimeout(timer);
    if (!attempt && hasWork() && options.canSpeak()) {
      timer = setTimeout(deliver, Math.max(0, quietAfter - Date.now()));
    }
  };
  const deliver = async () => {
    if (!hasWork() || !options.canSpeak()) {
      return;
    }
    const request = new AbortController();
    const outcomes = [...pending.values()].slice(0, 6);
    const stage = stages.entries().next().value;
    if (stage) {
      outcomes.length = 0;
    }
    const delivery = {
      request,
      claimed: false,
      ids: new Set(stage ? [stage[0]] : outcomes.map(({ id }) => id)),
    };
    attempt = delivery;
    const discard = () => {
      if (stage) {
        stages.delete(stage[0]);
      } else {
        outcomes.forEach(({ id }) => pending.delete(id));
      }
    };
    const claim = () => {
      if (request.signal.aborted || !options.canSpeak()) {
        return false;
      }
      delivery.claimed = true;
      quietAfter = Date.now() + options.quietMs;
      return true;
    };
    try {
      const reply = stage
        ? stage[1]
        : await options.respond(outcomes, request.signal);
      if (reply && !request.signal.aborted) {
        await options.speak(reply, request.signal, claim);
      } else {
        claim();
      }
      if (delivery.claimed && !request.signal.aborted) {
        discard();
      }
    } catch (failure) {
      if (
        !request.signal.aborted &&
        (failure as Error)?.name !== "AbortError"
      ) {
        discard();
        options.onError(failure);
      }
    } finally {
      attempt = undefined;
      wake();
    }
  };
  return {
    stage(id: string, text: string) {
      stages.set(id, text);
      wake();
    },
    enqueue(outcome: BoardTaskOutcome) {
      pending.set(outcome.id, outcome);
      wake();
    },
    consumed(id: string) {
      let removed = pending.delete(id);
      for (const key of stages.keys()) {
        if (key.startsWith(`${id}:`)) {
          stages.delete(key);
          removed = true;
        }
      }
      if (
        attempt &&
        [...attempt.ids].some((key) => key === id || key.startsWith(`${id}:`))
      ) {
        attempt.request.abort();
      }
      if (removed) {
        wake();
      }
    },
    activity() {
      quietAfter = Date.now() + options.quietMs;
      if (attempt && !attempt.claimed) {
        attempt.request.abort();
      }
      wake();
    },
    clear() {
      stages.clear();
      pending.clear();
      clearTimeout(timer);
      attempt?.request.abort();
    },
    wake,
  };
};
