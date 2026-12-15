import { CaptureUpdateAction } from "@fcboard/fcboard";
import { newElementWith, orderByFractionalIndex } from "@fcboard/element";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import type {
  FcboardElement,
  FcboardFreeDrawElement,
  OrderedFcboardElement,
} from "@fcboard/element/types";

import {
  boardWritingParts,
  insertionWritingForStroke,
  insertionWritingTargets,
} from "./insertionWriting";

import {
  growBoardTableWriting,
  tableWritingContact,
  tableWritingNeedsGrowth,
} from "./insertionWritingTables";

import type { TableWritingTarget } from "./insertionWritingTables";

type Contact = {
  stroke: FcboardFreeDrawElement;
  target: TableWritingTarget;
  points: number;
  x: number;
  y: number;
  groups: readonly string[];
};
type Table = {
  elements: readonly FcboardElement[];
  last: Map<string, { element: FcboardElement; version: number }>;
  parts: ReturnType<typeof boardWritingParts>;
};
const owner = (element: FcboardElement) =>
  element.customData?.fcInsertion?.id as string | undefined;

/** HTool MOVE composition. Live geometry stays ephemeral until the owning pen's undo capture. */
export class LiveTableWriting {
  private contacts = new Map<string, Contact>();
  private tables = new Map<string, Table>();
  constructor(
    private api: FcboardImperativeAPI,
    private writingParts = () => boardWritingParts(api.getSceneElements()),
  ) {}

  private members(scene: readonly FcboardElement[], id: string) {
    return scene.filter(
      (element) => owner(element) === id && !this.contacts.has(element.id),
    );
  }
  private stamp(table: Table, elements: readonly FcboardElement[]) {
    table.parts = boardWritingParts(elements);
    table.last = new Map(
      elements.map((element) => [
        element.id,
        { element, version: element.version },
      ]),
    );
  }
  private raw(element: FcboardElement) {
    const contact = this.contacts.get(element.id);
    if (!contact || !element.customData?.fcInsertion) {
      return element;
    }
    const { fcInsertion, ...data } = element.customData;
    return newElementWith(element, {
      groupIds: [...contact.groups],
      customData: data,
    });
  }
  private restore(scene: readonly FcboardElement[]) {
    // A page replacement, deletion or explicit table edit owns its new state.
    // Never resurrect a table merely because an old pointer is still alive.
    for (const [id, table] of this.tables) {
      const current = this.members(scene, id);
      if (
        current.length !== table.last.size ||
        current.some((element) => {
          const known = table.last.get(element.id);
          return (
            !known ||
            known.element !== element ||
            known.version !== element.version
          );
        })
      ) {
        this.tables.delete(id);
        for (const [stroke, contact] of this.contacts) {
          if (contact.target.tableId === id) {
            this.contacts.delete(stroke);
          }
        }
      }
    }
    if (!this.tables.size) {
      return scene;
    }
    const originals = new Map(
      [...this.tables.values()].flatMap((table) =>
        table.elements.map((element) => [element.id, element] as const),
      ),
    );
    const restored: FcboardElement[] = [];
    for (const element of scene) {
      if (this.contacts.has(element.id)) {
        restored.push(this.raw(element));
        continue;
      }
      const id = owner(element);
      if (!id || !this.tables.has(id)) {
        restored.push(element);
        continue;
      }
      const original = originals.get(element.id);
      if (original) {
        originals.delete(element.id);
        restored.push(original);
      }
    }
    return originals.size
      ? // Published scene entries and saved baselines have editor-assigned indices.
        orderByFractionalIndex([
          ...restored,
          ...originals.values(),
        ] as OrderedFcboardElement[])
      : restored;
  }
  private publish(scene: readonly FcboardElement[]) {
    const current = this.api.getSceneElements();
    if (
      scene.length !== current.length ||
      scene.some((element, index) => element !== current[index])
    ) {
      this.api.updateScene({
        elements: scene,
        captureUpdate: CaptureUpdateAction.EVENTUALLY,
      });
    }
    for (const [id, table] of this.tables) {
      this.stamp(table, this.members(scene, id));
    }
  }
  private targets() {
    return new Map(
      [...this.contacts].map(([id, contact]) => [id, contact.target]),
    );
  }
  private read(element: FcboardFreeDrawElement, contact: Contact) {
    const reset =
      contact.points > element.points.length ||
      contact.x !== element.x ||
      contact.y !== element.y;
    if (reset) {
      contact.points = 0;
      contact.target.bounds = {
        left: Infinity,
        right: -Infinity,
        top: Infinity,
        bottom: -Infinity,
      };
    }
    let changed = false;
    for (let index = contact.points; index < element.points.length; index++) {
      const point = element.points[index];
      const x = element.x + point[0];
      const y = element.y + point[1];
      if (!Number.isFinite(x + y)) {
        continue;
      }
      const bounds = contact.target.bounds;
      if (
        x < bounds.left ||
        x > bounds.right ||
        y < bounds.top ||
        y > bounds.bottom
      ) {
        changed = true;
      }
      bounds.left = Math.min(bounds.left, x);
      bounds.right = Math.max(bounds.right, x);
      bounds.top = Math.min(bounds.top, y);
      bounds.bottom = Math.max(bounds.bottom, y);
    }
    contact.points = element.points.length;
    contact.x = element.x;
    contact.y = element.y;
    return changed;
  }
  private render() {
    const scene = this.restore(this.api.getSceneElements());
    if (!this.contacts.size) {
      this.publish(scene);
      this.tables.clear();
      return;
    }
    const active = new Set(this.contacts.keys());
    const drafts = new Map(this.contacts);
    for (const element of scene) {
      drafts.delete(element.id);
    }
    const input = drafts.size
      ? [...scene, ...Array.from(drafts.values(), ({ stroke }) => stroke)]
      : scene;
    const next = growBoardTableWriting(input, active, {
      preview: true,
      targets: this.targets(),
      active,
    });
    this.publish(drafts.size ? next.filter(({ id }) => !drafts.has(id)) : next);
  }
  progress = (
    element: FcboardFreeDrawElement,
    phase: "start" | "update" | "cancel" | "settled",
    native?: Parameters<
      Parameters<FcboardImperativeAPI["onInkProgress"]>[0]
    >[2],
  ) => {
    if (phase === "settled") {
      if (this.contacts.size) {
        this.render();
      }
      return;
    }
    if (phase === "cancel") {
      if (!this.contacts.has(element.id)) {
        return;
      }
      const scene = this.restore(this.api.getSceneElements());
      this.contacts.delete(element.id);
      // Restore before dropping the last table baseline, then reapply other contacts.
      this.publish(scene);
      this.render();
      return;
    }
    if (phase === "start") {
      if (element.customData?.fcGenerated || element.customData?.fcInsertion) {
        return;
      }
      const start = element.points[0];
      if (!start) {
        return;
      }
      const parts = this.writingParts();
      if (!parts.length) {
        return;
      }
      const point = [element.x + start[0], element.y + start[1]];
      let target = tableWritingContact(parts, point);
      const assist = element.customData?.fcInk?.assist;
      if (!target && (!assist || assist === "text")) {
        const hit = insertionWritingForStroke(
          insertionWritingTargets(parts),
          [point],
          element.strokeWidth,
        );
        if (hit && !hit.target.angle) {
          target = { tableId: hit.target.insertion.id, cell: hit.target.index };
        }
      }
      if (!target) {
        return;
      }
      const scene = this.restore(this.api.getSceneElements());
      if (!this.tables.has(target.tableId)) {
        const elements = this.members(scene, target.tableId);
        const table: Table = { elements, last: new Map(), parts: [] };
        // The baseline is restored, while validation follows currently displayed geometry.
        this.stamp(
          table,
          this.members(this.api.getSceneElements(), target.tableId),
        );
        this.tables.set(target.tableId, table);
      }
      const contact: Contact = {
        stroke: element,
        target: {
          ...target,
          bounds: {
            left: Infinity,
            right: -Infinity,
            top: Infinity,
            bottom: -Infinity,
          },
        },
        points: 0,
        x: element.x,
        y: element.y,
        groups: element.groupIds,
      };
      this.read(element, contact);
      this.contacts.set(element.id, contact);
      native?.trackBounds?.();
      return;
    }
    const contact = this.contacts.get(element.id);
    const table = contact && this.tables.get(contact.target.tableId);
    if (
      contact &&
      table &&
      (native?.bounds
        ? this.readBounds(contact, native.bounds)
        : this.read(element, contact)) &&
      (table.parts[0]?.insertion.kind === "table"
        ? tableWritingNeedsGrowth(table.parts, contact.target)
        : table.parts.some((part) => {
            const box = contact.target.bounds;
            return (
              part.rectangle &&
              part.insertion.textIndex === contact.target.cell &&
              (box.left < part.x ||
                box.top < part.y ||
                box.right > part.x + part.width ||
                box.bottom > part.y + part.height)
            );
          }))
    ) {
      this.render();
    }
  };
  private readBounds(
    contact: Contact,
    [left, top, right, bottom]: readonly [number, number, number, number],
  ) {
    const bounds = contact.target.bounds;
    const changed =
      left < bounds.left ||
      top < bounds.top ||
      right > bounds.right ||
      bottom > bounds.bottom;
    bounds.left = Math.min(bounds.left, left);
    bounds.top = Math.min(bounds.top, top);
    bounds.right = Math.max(bounds.right, right);
    bounds.bottom = Math.max(bounds.bottom, bottom);
    return changed;
  }
  commit = (element: FcboardFreeDrawElement) => {
    if (!this.contacts.size && !this.writingParts().length) {
      return;
    }
    const restored = this.restore(this.api.getSceneElements());
    const contact = this.contacts.get(element.id);
    if (contact) {
      this.read(element, contact);
    }
    const active = new Set(this.contacts.keys());
    const next = growBoardTableWriting(restored, new Set([element.id]), {
      targets: this.targets(),
      active,
    });
    this.contacts.delete(element.id);
    for (const [id, table] of this.tables) {
      table.elements = this.members(next, id);
    }
    this.publish(next);
    // Other contacts are reapplied only by settled, after the core records this one.
    for (const [id] of this.tables) {
      if (
        ![...this.contacts.values()].some((item) => item.target.tableId === id)
      ) {
        this.tables.delete(id);
      }
    }
  };
  clear = () => {
    const scene = this.restore(this.api.getSceneElements());
    this.publish(scene);
    this.contacts.clear();
    this.tables.clear();
  };
}
