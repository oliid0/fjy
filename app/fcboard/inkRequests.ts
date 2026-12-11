import {
  latestFunctionInk,
  latestMathInk,
  mathInkTouches,
} from "./functionInk";
import { calculationInk, lastCalculationBoundary } from "./calculationInk";
import { latestShapeInk } from "./shapeRecognition";

import type { InkInput } from "./digitalInk";

const region = (ink: InkInput, mode: string) => {
  if (mode === "shape") {
    return latestShapeInk(ink);
  }
  if (mode === "text" || mode === "language") {
    // Detached dots and horizontal Chinese strokes still belong to a word.
    // Derive the gap from local stroke size, so zoom and handwriting size do
    // not turn every pen lift into a separate recognition request.
    const sizes = ink
      .map((stroke) => {
        let left = Infinity;
        let right = -Infinity;
        let top = Infinity;
        let bottom = -Infinity;
        for (const [x, y] of stroke) {
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
        return Math.max(right - left, bottom - top);
      })
      .filter((size) => Number.isFinite(size) && size > 0)
      .sort((a, b) => a - b);
    return latestFunctionInk(ink, {
      rowGap: 0.8,
      minimumGap: Math.max(8, (sizes[Math.floor(sizes.length / 2)] || 0) / 2),
      horizontalGapScale: 2,
      useGroupHeight: true,
    });
  }
  if (mode === "function" || mode === "calculation") {
    return latestMathInk(ink, mode === "calculation");
  }
  return latestFunctionInk(ink, { useGroupHeight: true });
};

export const extendsInkRequest = (
  entry: { ink: InkInput; mode: string },
  incoming: InkInput,
) => {
  const { ink, mode } = entry;
  if (mode === "calculation" && calculationInk(ink).complete) {
    return false;
  }
  if (mode === "function" || mode === "calculation") {
    return mathInkTouches(ink, incoming, mode === "calculation");
  }
  const included = region([...ink, ...incoming], mode);
  return Array.from(included).some((index) => index < ink.length);
};

/** Math and translation regions keep their submitted work until completion or erasure. */
export class InkRequests {
  private entries = new Map<
    AbortController,
    {
      ids: string[];
      ink: InkInput;
      mode: string;
      started: boolean;
      failed: boolean;
      current?: () => boolean;
      timer?: ReturnType<typeof setTimeout>;
      run?: () => void;
      release?: () => void;
    }
  >();
  available(id: string) {
    return !Array.from(this.entries.values()).some((entry) =>
      entry.ids.includes(id),
    );
  }
  source<T>(
    pending: readonly T[],
    mode: string,
    id: (item: T) => string,
    ink: (items: readonly T[]) => InkInput,
  ) {
    const available = pending.filter((item) => this.available(id(item)));
    const included = region(ink(available), mode);
    let fresh = available.filter((_, index) => included.has(index));
    if (mode === "calculation" && fresh.length > 3) {
      fresh = fresh.slice(lastCalculationBoundary(ink(fresh)));
    }
    if (!fresh.length) {
      return [];
    }
    const selected = new Set(fresh.map(id));
    const candidates = new Set(pending.map(id));
    let added = true;
    while (added) {
      added = false;
      const connected = ink(pending.filter((item) => selected.has(id(item))));
      for (const [request, entry] of this.entries) {
        if (
          entry.mode === mode &&
          entry.ids.every((value) => candidates.has(value)) &&
          extendsInkRequest(entry, connected)
        ) {
          this.cancel(request);
          entry.ids.forEach((value) => selected.add(value));
          added = true;
        }
      }
    }
    return pending.filter((item) => selected.has(id(item)));
  }
  reserve(
    request: AbortController,
    ids: string[],
    ink: InkInput,
    mode: string,
    current?: () => boolean,
    release?: () => void,
  ) {
    this.entries.set(request, {
      ids,
      ink,
      mode,
      started: false,
      failed: false,
      current,
      release,
    });
  }
  /** Every region owns its debounce; other regions may keep writing meanwhile. */
  schedule(request: AbortController, work: () => void, delay: number) {
    const entry = this.entries.get(request);
    if (entry) {
      clearTimeout(entry.timer);
      entry.run = () => {
        clearTimeout(entry.timer);
        entry.timer = undefined;
        entry.run = undefined;
        if (entry.current && !entry.current()) {
          this.cancel(request);
        } else {
          work();
        }
      };
      entry.timer = setTimeout(entry.run, delay);
    }
  }
  /** A pen change ends the previous pen's pause for completing a stroke. */
  flush(mode: string) {
    if (mode === "function" || mode === "calculation" || mode === "language") {
      return;
    }
    for (const entry of this.entries.values()) {
      if (entry.mode === mode) {
        entry.run?.();
      }
    }
  }

  /** A new contact revises only nearby requests, including its own pending debounce. */
  revise(input: InkInput | (() => InkInput), mode: string) {
    let ink: InkInput | undefined;
    for (const [request, entry] of this.entries) {
      if (entry.mode !== mode) {
        continue;
      }
      ink ??= typeof input === "function" ? input() : input;
      if (ink.length && extendsInkRequest(entry, ink)) {
        this.cancel(request);
      }
    }
  }
  private cancel(request: AbortController) {
    const entry = this.entries.get(request);
    clearTimeout(entry?.timer);
    this.entries.delete(request);
    request.abort();
    entry?.release?.();
  }
  start(request: AbortController) {
    const entry = this.entries.get(request);
    if (entry) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
      entry.run = undefined;
      entry.started = true;
    }
  }
  finish(request: AbortController, failed: boolean) {
    const entry = this.entries.get(request);
    if (!entry) {
      return;
    }
    clearTimeout(entry.timer);
    entry.release?.();
    entry.release = undefined;
    if (!failed || request.signal.aborted) {
      this.entries.delete(request);
    } else {
      entry.failed = true;
      // Retain failed regions so unchanged ink is not included in the next query.
      if (this.entries.size > 100) {
        const oldest = Array.from(this.entries).find(([, item]) => item.failed);
        if (oldest) {
          this.entries.delete(oldest[0]);
        }
      }
    }
  }
  get busy() {
    return Array.from(this.entries.values()).some(
      (entry) => entry.started && !entry.failed,
    );
  }
  prune(visible: readonly string[] | Set<string>) {
    const ids = visible instanceof Set ? visible : new Set(visible);
    for (const [request, entry] of this.entries) {
      if (
        entry.ids.some((id) => !ids.has(id)) ||
        (entry.current && !entry.current())
      ) {
        this.cancel(request);
      }
    }
  }
  cancelAll() {
    this.entries.forEach((_, request) => this.cancel(request));
  }
}
