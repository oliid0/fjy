/** Stable final transcript segments form ordered commands while capture stays open. */
export const createVoiceTurns = (
  execute: (
    text: string,
    signal: AbortSignal,
    brain?: import("./duplexSpeech").BrainReply,
  ) => Promise<void>,
  onError: (failure: unknown) => void,
  delay = 3000,
  options: {
    interrupt?: boolean;
    concurrent?: boolean | ((text: string) => boolean);
    immediate?: (text: string) => boolean;
    onInterruption?: () => void;
    onActivity?: () => void;
    onIdle?: () => void;
  } = {},
) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fragments: string[] = [];
  let stopped = false;
  let queued = Promise.resolve();
  const requests = new Set<AbortController>();
  const cancelRequests = () => {
    requests.forEach((request) => request.abort());
    requests.clear();
    queued = Promise.resolve();
  };
  const reset = () => {
    clearTimeout(timer);
    fragments = [];
    cancelRequests();
  };
  const flush = (brain?: import("./duplexSpeech").BrainReply) => {
    clearTimeout(timer);
    const text = fragments.join(" ").trim();
    fragments = [];
    if (stopped || !text) {
      return;
    }
    const request = new AbortController();
    requests.add(request);
    const concurrent =
      typeof options.concurrent === "function"
        ? options.concurrent(text)
        : options.concurrent;
    const previous = concurrent ? Promise.resolve() : queued;
    const task = previous
      .then(async () => {
        if (!request.signal.aborted) {
          if (brain) {
            await execute(text, request.signal, brain);
          } else {
            await execute(text, request.signal);
          }
        }
      })
      .catch((failure) => {
        if (!request.signal.aborted) {
          onError(failure);
        }
      })
      .finally(() => {
        requests.delete(request);
        if (!stopped && !requests.size && !fragments.length) {
          options.onIdle?.();
        }
      });
    queued = Promise.all([queued, task]).then(() => {});
  };
  return {
    activity() {
      if (stopped) {
        return;
      }
      options.onActivity?.();
      if (fragments.length) {
        clearTimeout(timer);
        timer = setTimeout(flush, delay);
      }
    },
    push(
      text: string,
      endOfTurn = false,
      brain?: import("./duplexSpeech").BrainReply,
    ) {
      if (stopped || !text.trim()) {
        return;
      }
      options.onActivity?.();
      const immediate = options.immediate?.(text.trim());
      if (immediate) {
        reset();
      } else if (options.interrupt && !fragments.length) {
        cancelRequests();
      }
      if (immediate || (options.interrupt && !fragments.length)) {
        options.onInterruption?.();
      }
      fragments.push(text.trim());
      clearTimeout(timer);
      if (immediate || endOfTurn) {
        flush(brain);
      } else {
        timer = setTimeout(flush, delay);
      }
    },
    inputPending: () => fragments.length > 0,
    reset,
    stop() {
      stopped = true;
      reset();
    },
  };
};
export type VoiceTurns = ReturnType<typeof createVoiceTurns>;
