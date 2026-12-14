import { registerPlugin } from "@capacitor/core";
import {
  prepareNativeEraseStroke,
  restoreEraseFragments,
} from "@fcboard/fcboard/eraser/stroke";

import type {
  NativeEraserBackend,
  NativeEraseUpdate,
  NativeInkClipBackend,
} from "@fcboard/fcboard/eraser/stroke";
import type {
  FcboardElement,
  FcboardFreeDrawElement,
} from "@fcboard/element/types";

const plugin = registerPlugin<{
  synchronize(options: { owner: string; payload: string }): Promise<void>;
  erase(options: { owner: string; payload: string }): Promise<{
    patches: { id: string; pieces: string; nibHit: boolean }[];
  }>;
  release(options: { owner: string }): Promise<void>;
  clip(options: { payload: string }): Promise<{
    pieces: string;
    nibHit: boolean;
  }>;
}>("FcboardNativeEraser");

const encodeBytes = (bytes: Uint8Array) => {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  }
  return btoa(chunks.join(""));
};

const encodeSweep = (path: readonly { x: number; y: number }[]) => {
  const bytes = new Uint8Array(path.length * 16);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < path.length; i++) {
    view.setFloat64(i * 16, path[i].x);
    view.setFloat64(i * 16 + 8, path[i].y);
  }
  return encodeBytes(bytes);
};

// Match the worker's big-endian float64 result format. Large, interpolated
// centerlines otherwise parse five decimal JSON numbers per sample on Android.
const encodeSamples = (
  samples: ReturnType<typeof prepareNativeEraseStroke>["samples"],
  retain: (view: DataView) => void,
  sources?: readonly number[],
) => {
  if (samples.length < 64) {
    return {
      samples: samples.map((p, i) => [
        p.x,
        p.y,
        p.pressure,
        p.distance,
        p.brushWidth,
        ...(sources ? [sources[i]] : []),
      ]),
    };
  }
  const bytes = new Uint8Array(samples.length * 40);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const p of samples) {
    view.setFloat64(offset, p.x);
    view.setFloat64(offset + 8, p.y);
    view.setFloat64(offset + 16, p.pressure);
    view.setFloat64(offset + 24, p.distance);
    view.setFloat64(offset + 32, p.brushWidth);
    offset += 40;
  }
  retain(view);
  if (sources) {
    const indices = new DataView(new ArrayBuffer(samples.length * 4));
    sources.forEach((source, i) => indices.setUint32(i * 4, source));
    return {
      samplesBinary: encodeBytes(bytes),
      sourcesBinary: encodeBytes(new Uint8Array(indices.buffer)),
    };
  }
  return { samplesBinary: encodeBytes(bytes) };
};

type Cached = {
  source: FcboardFreeDrawElement;
  version: number;
  nonce: number;
  geometry?: Omit<
    ReturnType<typeof prepareNativeEraseStroke>,
    "samples" | "sources"
  >;
  payload?: unknown;
  failure?: { reason: unknown };
};

/** The native worker owns the index and all repeated sweep/clip calculations.
 * Send only version deltas; canonical rendered geometry is prepared once when
 * a stroke first enters the index, never for every eraser motion sample. */
export const createNativeEraserBackend = (owner: string) => {
  const clip: NativeInkClipBackend = async (element, cuts) => {
    const geometry = prepareNativeEraseStroke(element);
    let source: DataView | undefined;
    const result = await plugin.clip({
      payload: JSON.stringify({
        stroke: {
          id: element.id,
          cap: geometry.cap,
          brush: geometry.brush,
          brushAngle: geometry.brushAngle,
          brushAspect: geometry.brushAspect,
          ...encodeSamples(
            geometry.samples,
            (view) => {
              source = view;
            },
            geometry.sources,
          ),
          nibOutline: geometry.nibOutline.map((p) => [p.x, p.y]),
          nibSource: element.points.length - 1,
        },
        cuts,
      }),
    });
    return restoreEraseFragments(element, decodePieces(result.pieces, source), {
      ...geometry,
      nibHit: result.nibHit,
    });
  };
  // Keep at most the same byte budget as sixteen spare 256x256 ARGB
  // tiles. Eviction affects only reconstruction cost, never sample precision.
  const originals = new Map<Cached, DataView>();
  let bytes = 0;
  const drop = (entry?: Cached) => {
    if (entry && originals.has(entry)) {
      bytes -= originals.get(entry)!.byteLength;
      originals.delete(entry);
    }
  };
  const retain = (entry: Cached, view: DataView) => {
    drop(entry);
    originals.set(entry, view);
    bytes += view.byteLength;
    while (bytes > 4 * 1024 * 1024) {
      drop(originals.keys().next().value);
    }
  };
  const cache = new Map<string, Cached>();
  const indexed = new Map<string, Cached>();
  const dirty = new Map<string, Cached>();
  const removed = new Set<string>();
  let epoch = 0;
  const preparation = new Map<string, Cached>();
  const prepare = (entry: Cached) => {
    if (entry.failure) {
      throw entry.failure.reason;
    }
    if (!entry.payload) {
      const {
        samples,
        sources: _sources,
        ...geometry
      } = prepareNativeEraseStroke(entry.source);
      entry.geometry = geometry;
      entry.payload = {
        id: entry.source.id,
        cap: geometry.cap,
        brush: geometry.brush,
        brushAngle: geometry.brushAngle,
        brushAspect: geometry.brushAspect,
        ...encodeSamples(samples, (view) => retain(entry, view)),
        nibOutline: geometry.nibOutline.map((p) => [p.x, p.y]),
      };
    }
    return entry.payload;
  };
  let preparationTimer: ReturnType<typeof setTimeout> | undefined;
  let indexing: Promise<void> | undefined;
  let sweeps = 0;
  let submittedEpoch: number | undefined;
  const batchSize = 16;
  const confirmIndex = (entries: Map<string, Cached>, removals: string[]) => {
    for (const id of removals) {
      indexed.delete(id);
      removed.delete(id);
    }
    for (const [id, entry] of entries) {
      indexed.set(id, entry);
      // Drop the base64 string. Dense patches reference the exact source bytes.
      entry.payload = undefined;
      if (dirty.get(id) === entry) {
        dirty.delete(id);
      }
    }
  };
  const indexBatch = async (
    entries: Map<string, Cached>,
    removals: string[],
  ) => {
    const stamp = epoch;
    await plugin.synchronize({
      owner,
      payload: JSON.stringify({
        updates: [...entries.values()].map((entry) => entry.payload),
        removals,
      }),
    });
    if (epoch === stamp) {
      confirmIndex(entries, removals);
    }
  };
  const schedulePreparation = () => {
    if (
      preparationTimer !== undefined ||
      indexing ||
      sweeps ||
      (!preparation.size && !removed.size)
    ) {
      return;
    }
    preparationTimer = setTimeout(() => {
      preparationTimer = undefined;
      if (sweeps) {
        return;
      }
      const stamp = epoch;
      const entries = new Map<string, Cached>();
      const began = performance.now();
      for (const [id, entry] of preparation) {
        preparation.delete(id);
        if (cache.get(id) !== entry) {
          continue;
        }
        try {
          prepare(entry);
          entries.set(id, entry);
        } catch (reason) {
          entry.failure = { reason };
        }
        // Keep recognition, result placement and ordinary editor work responsive
        // while a loaded dense page prepares its existing stroke geometry.
        if (entries.size >= batchSize || performance.now() - began >= 4) {
          break;
        }
      }
      const removals = [...removed];
      if (!entries.size && !removals.length) {
        schedulePreparation();
        return;
      }
      indexing = indexBatch(entries, removals)
        .catch(() => {
          // The next sweep retries the authoritative deltas.
        })
        .finally(() => {
          if (epoch === stamp) {
            indexing = undefined;
            if (preparation.size) {
              schedulePreparation();
            }
          }
        });
    }, 0);
  };

  const update = (
    elements: readonly FcboardElement[],
    removals: readonly string[],
  ) => {
    for (const id of removals) {
      drop(cache.get(id));
      cache.delete(id);
      preparation.delete(id);
      dirty.delete(id);
      removed.add(id);
    }
    for (const source of elements) {
      if (
        source.type !== "freedraw" ||
        source.isDeleted ||
        source.locked ||
        !source.points.length
      ) {
        drop(cache.get(source.id));
        if (cache.delete(source.id) || indexed.has(source.id)) {
          preparation.delete(source.id);
          dirty.delete(source.id);
          removed.add(source.id);
        }
        continue;
      }
      const previous = cache.get(source.id);
      if (
        previous?.source === source &&
        previous.version === source.version &&
        previous.nonce === source.versionNonce
      ) {
        continue;
      }
      drop(previous);
      const entry: Cached = {
        source,
        version: source.version,
        nonce: source.versionNonce,
      };
      cache.set(source.id, entry);
      dirty.set(source.id, entry);
      preparation.set(source.id, entry);
      removed.delete(source.id);
    }
  };
  const synchronize = (
    elements: readonly FcboardElement[],
    removals: readonly string[],
  ) => {
    update(elements, removals);
    schedulePreparation();
  };
  const cut: NativeEraserBackend = async (_elements, path, width, height) => {
    const stamp = epoch;
    const entries = [...dirty.entries()];
    const batch = new Map<string, Cached>();
    let began = performance.now();
    for (let i = 0; i < entries.length; i++) {
      const [id, entry] = entries[i];
      if (cache.get(id) !== entry) {
        continue;
      }
      preparation.delete(id);
      prepare(entry);
      batch.set(id, entry);
      // Bound the JSON encoding and native parse too. A single board-sized
      // stringify after the time-sliced preparation would still block taps.
      if (batch.size === batchSize && i + 1 < entries.length) {
        for (const [key, version] of batch) {
          if (cache.get(key) !== version) {
            batch.delete(key);
          }
        }
        if (batch.size) {
          await indexBatch(batch, []);
          if (epoch !== stamp) {
            return [];
          }
        }
        batch.clear();
      }
      // A dense page may reach the first eraser before idle preparation. Do not
      // turn that first gesture into one synchronous board-sized JS task.
      if (i + 1 < entries.length && performance.now() - began >= 4) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (epoch !== stamp) {
          return [];
        }
        began = performance.now();
      }
    }
    const updates: unknown[] = [];
    for (const [id, entry] of batch) {
      if (cache.get(id) !== entry) {
        batch.delete(id);
        continue;
      }
      updates.push(entry.payload);
    }
    const removals = [...removed];
    const pending = plugin.erase({
      owner,
      payload: JSON.stringify({
        updates,
        removals,
        sweep: encodeSweep(path),
        width,
        height,
      }),
    });
    // The native worker now owns a frozen set of candidates. Ink added
    // after this point cannot be included in this eraser's vector result.
    submittedEpoch = stamp;
    const result = await pending;
    if (epoch !== stamp) {
      return [];
    }
    confirmIndex(batch, removals);
    const patches: NativeEraseUpdate[] = [];
    began = performance.now();
    for (let i = 0; i < result.patches.length; i++) {
      const patch = result.patches[i];
      const entry = indexed.get(patch.id);
      if (!entry) {
        throw new Error("Native eraser returned an unknown stroke");
      }
      // The editor can reject a stale result after a concurrent edit/cancel.
      // Force the next synchronization to restore authoritative scene geometry.
      if (cache.get(patch.id) === entry) {
        dirty.set(patch.id, entry);
      }
      if (
        entry.version !== entry.source.version ||
        entry.nonce !== entry.source.versionNonce
      ) {
        continue;
      }
      const pieces = decodePieces(
        patch.pieces,
        originals.get(entry),
        entry.source,
      );
      patches.push({
        source: entry.source,
        version: entry.version,
        nonce: entry.nonce,
        survivors: restoreEraseFragments(entry.source, pieces, {
          ...entry.geometry!,
          nibHit: patch.nibHit,
        }),
      });
      if (i + 1 < result.patches.length && performance.now() - began >= 4) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (epoch !== stamp) {
          return [];
        }
        began = performance.now();
      }
    }
    return patches;
  };
  const erase: NativeEraserBackend = async (...args) => {
    const stamp = epoch;
    sweeps++;
    try {
      if (indexing) {
        await indexing;
      }
      return stamp === epoch ? await cut(...args) : [];
    } finally {
      if (submittedEpoch === stamp) {
        submittedEpoch = undefined;
      }
      sweeps--;
      schedulePreparation();
    }
  };
  const reset = () => {
    indexing = undefined;
    epoch++;
    clearTimeout(preparationTimer);
    preparationTimer = undefined;
    preparation.clear();
    originals.clear();
    bytes = 0;
    cache.clear();
    indexed.clear();
    dirty.clear();
    removed.clear();
    return plugin.release({ owner });
  };
  return {
    erase,
    clip,
    synchronize,
    reset,
    submitted: () => submittedEpoch === epoch,
  };
};

const decodePieces = (
  packed: string,
  source?: DataView,
  element?: FcboardFreeDrawElement,
) => {
  let regenerated:
    | ReturnType<typeof prepareNativeEraseStroke>["samples"]
    | undefined;
  const binary = atob(packed);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const pieces = [];
  const pointBytes = 5 * Float64Array.BYTES_PER_ELEMENT;
  let offset = 0;
  while (offset < view.byteLength) {
    const header = view.getInt32(offset);
    offset += 4;
    const count = Math.abs(header);
    if (header < 0 && !source && !regenerated && element) {
      regenerated = prepareNativeEraseStroke(element).samples;
    }
    const start = header < 0 ? view.getUint32(offset) : 0;
    if (header < 0) {
      offset += 4;
    }
    const available = source
      ? source.byteLength / pointBytes
      : regenerated?.length ?? 0;
    if (
      !count ||
      (header < 0 && (count < 3 || start + count - 2 > available)) ||
      (header < 0 ? 2 : count) * pointBytes > view.byteLength - offset
    ) {
      throw new Error("Native eraser returned invalid geometry");
    }
    const piece = [];
    for (let index = 0; index < count; index++) {
      const interior = header < 0 && index > 0 && index < count - 1;
      if (interior && regenerated) {
        piece.push(regenerated[start + index - 1]);
        continue;
      }
      const data = interior ? source! : view;
      const pos = interior ? (start + index - 1) * pointBytes : offset;
      if (!interior) {
        offset += pointBytes;
      }
      const x = data.getFloat64(pos);
      const y = data.getFloat64(pos + 8);
      const pressure = data.getFloat64(pos + 16);
      const distance = data.getFloat64(pos + 24);
      const brushWidth = data.getFloat64(pos + 32);
      if (
        !Number.isFinite(x + y + pressure + distance + brushWidth) ||
        brushWidth < 0
      ) {
        throw new Error("Native eraser returned invalid geometry");
      }
      piece.push({ x, y, pressure, distance, brushWidth });
    }
    pieces.push(piece);
  }
  return pieces;
};
