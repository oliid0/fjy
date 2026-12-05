const EMBEDDING_SIZE = 192;
const KNOWN_SPEAKER = 0.6;
const AMBIGUOUS_SPEAKER = 0.5;

const normalized = (vector: readonly number[]) => {
  const norm = Math.hypot(...vector);
  return norm > 0 && Number.isFinite(norm)
    ? vector.map((feature) => feature / norm)
    : undefined;
};

export type RecordingSpeakerMatcher = (
  embedding: unknown,
) => string | undefined;

/** Keep anonymous clusters in memory for this recording, including pause/resume. */
export const createRecordingSpeakerMatcher = (): RecordingSpeakerMatcher => {
  const profiles: number[][] = [];
  return (embedding) => {
    if (
      !Array.isArray(embedding) ||
      embedding.length !== EMBEDDING_SIZE ||
      !embedding.every(
        (value) => typeof value === "number" && Number.isFinite(value),
      )
    ) {
      return;
    }
    const vector = normalized(embedding);
    if (!vector) {
      return;
    }
    let best = -1;
    let similarity = -1;
    for (const [index, profile] of profiles.entries()) {
      const score = profile.reduce(
        (sum, value, offset) => sum + value * vector[offset],
        0,
      );
      if (score > similarity) {
        best = index;
        similarity = score;
      }
    }
    if (similarity >= KNOWN_SPEAKER) {
      profiles[best] = normalized(
        profiles[best].map((value, offset) => 3 * value + vector[offset]),
      )!;
    } else if (similarity < AMBIGUOUS_SPEAKER && profiles.length < 64) {
      best = profiles.push(vector) - 1;
    } else {
      return;
    }
    return "ABCDEFGHIJKLMNOPQRSTUVWXYZ"[best] || String(best + 1);
  };
};
