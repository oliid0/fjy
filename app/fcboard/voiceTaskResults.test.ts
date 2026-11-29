import { createVoiceTaskResults } from "./voiceTaskResults";

const outcome = {
  id: "drawing",
  goal: "Create editable artwork",
  receipts: [{ name: "canvas.ink", result: { ids: ["line"] } }],
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("keeps the real result pending when input withdraws an older proposed reply", async () => {
  let respondLate!: (text: string) => void;
  const respond = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          respondLate = resolve;
        }),
    )
    .mockResolvedValue("A line now connects the two points.");
  const played = vi.fn();
  const results = createVoiceTaskResults({
    canSpeak: () => true,
    respond,
    speak: async (text, _signal, claim) => {
      if (claim()) {
        played(text);
      }
    },
    onError: vi.fn(),
    quietMs: 450,
  });
  try {
    results.enqueue(outcome);
    await vi.advanceTimersByTimeAsync(1);
    expect(respond.mock.calls[0][0]).toEqual([outcome]);
    results.activity();
    expect((respond.mock.calls[0][1] as AbortSignal).aborted).toBe(true);
    respondLate("Stale output");
    await vi.advanceTimersByTimeAsync(449);
    expect(played).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(played.mock.calls).toEqual([
      ["A line now connects the two points."],
    ]);
    results.wake();
    await vi.advanceTimersByTimeAsync(1000);
    expect(played).toHaveBeenCalledTimes(1);
  } finally {
    results.clear();
  }
});

it("does not present a result consumed by a foreground wait or dropped with its session", async () => {
  let ready = false;
  const respond = vi.fn().mockResolvedValue("An outcome");
  const results = createVoiceTaskResults({
    canSpeak: () => ready,
    respond,
    speak: vi.fn(),
    onError: vi.fn(),
    quietMs: 450,
  });
  results.enqueue(outcome);
  results.consumed(outcome.id);
  results.enqueue({ ...outcome, id: "old-session" });
  results.clear();
  ready = true;
  results.wake();
  await vi.advanceTimersByTimeAsync(1000);
  expect(respond).not.toHaveBeenCalled();
});
