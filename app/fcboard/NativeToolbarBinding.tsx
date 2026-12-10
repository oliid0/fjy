import { useEffect, useRef } from "react";

import { Capacitor, registerPlugin } from "@capacitor/core";
import { colorToHex } from "@fcboard/common";
import { nativeInkPalettes } from "@fcboard/element/nativeInkColor";

import {
  readToolbarItems,
  type ToolbarItem,
} from "@fcboard/fcboard/toolbarPreferences";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

type Control = {
  label: string;
  text: string;
  enabled: boolean;
  selected: boolean;
  rtl: boolean;
};

const toolbar = registerPlugin<{
  activate(): Promise<void>;
  synchronize(state: {
    viewport: number;
    visible: boolean;
    collapsed: boolean;
    collapseEnabled: boolean;
    reversed: boolean;
    viewMode: boolean;
    multi: boolean;
    fine: string;
    thick: string;
    fineGradient?: readonly string[];
    thickGradient?: readonly string[];
    dual: boolean;
    items: readonly ToolbarItem[];
    controls: Record<string, Control>;
  }): Promise<void>;
  addListener(
    name: "action",
    listener: (event: { id: string; scroll: number }) => void,
  ): Promise<{ remove(): Promise<void> }>;
}>("FcboardNativeToolbar");

const controls = {
  menu: "[data-testid='main-menu-trigger']",
  previous: "[data-board-toolbar='previous']",
  boards: "[data-board-switcher]",
  next: "[data-board-toolbar='next']",
  new: "[data-board-toolbar='new']",
  split: "[data-split-launcher]",
  collab: ".fc-toolbar-cloud",
  pen: "[data-toolbar-pen]",
  eraser: "[data-toolbar-eraser]",
  select: "[data-board-toolbar='select']",
  swap: "[data-board-toolbar='swap']",
  collapse: ".fc-toolbar-visibility",
  edit: ".disable-view-mode",
} as const;

function buttonFor(root: HTMLElement, id: string) {
  const shortcut = id === "splitTool" ? "split" : id;
  const selector = Object.prototype.hasOwnProperty.call(controls, id)
    ? controls[id as keyof typeof controls]
    : /^[A-Za-z]+$/.test(shortcut)
    ? `[data-toolbar-item="${shortcut}"] button`
    : undefined;
  return selector ? root.querySelector<HTMLButtonElement>(selector) : null;
}

function buttonState(button: HTMLButtonElement): Control {
  const label = button.querySelector<HTMLElement>(
    ".ToolIcon__label, :scope > span:not(.ToolIcon__icon)",
  );
  return {
    label:
      button.getAttribute("aria-label") ||
      button.title ||
      label?.textContent?.trim() ||
      "",
    text:
      label && getComputedStyle(label).display !== "none"
        ? label.textContent?.trim() || ""
        : "",
    enabled: !button.disabled,
    selected: button.classList.contains("ToolIcon--selected"),
    rtl: getComputedStyle(button).direction === "rtl",
  };
}

/** Existing panel owners keep their action handlers and nonpainting anchors.
 * The bridge never measures a Web toolbar button or sends a rendered icon. */
export const NativeToolbarBinding = ({
  api,
  presented,
}: {
  api: FcboardImperativeAPI;
  presented: boolean;
}) => {
  const activate = useRef<() => void>(() => {});
  useEffect(() => {
    if (
      Capacitor.getPlatform() !== "android" ||
      !Capacitor.isPluginAvailable("FcboardNativeToolbar")
    ) {
      return;
    }
    const html = document.documentElement;
    let stopped = false;
    let frame = 0;
    let previous = "";
    let stateKey = "";
    let toolbarRoot: HTMLElement | null = null;
    const panelSelector =
      ".fc-timer-fullscreen, .fc-split-board, .MuiModal-root:not(.MuiModal-hidden), [aria-modal='true']:not(.MuiModal-hidden *)";
    const projection = () =>
      !!toolbarRoot?.closest(".fc-projection-fullscreen");
    const find = () =>
      document.querySelector<HTMLElement>(".app .fcboard .fc-unified-toolbar");
    const sync = () => {
      frame = 0;
      const root = find();
      if (root !== toolbarRoot) {
        watchToolbar.disconnect();
        toolbarRoot = root;
        if (root) {
          watchToolbar.observe(root, {
            subtree: true,
            childList: true,
            characterData: true,
            attributes: true,
            attributeFilter: [
              "aria-label",
              "aria-pressed",
              "disabled",
              "class",
              "title",
            ],
          });
        }
      }
      if (!root) {
        return;
      }
      const state = api.getAppState();
      const items = readToolbarItems();
      const snapshot: Record<string, Control> = {};
      const ids = [
        ...Object.keys(controls),
        ...items.map((id) => (id === "split" ? "splitTool" : id)),
      ];
      for (const id of ids) {
        const button = buttonFor(root, id);
        if (button) {
          snapshot[id] = buttonState(button);
        }
      }
      const primaryTip = state.whiteboardPenTip || "fine";
      const fineGradient =
        primaryTip === "fine"
          ? state.currentItemInkGradient
          : state.whiteboardPenTips?.fine?.gradient;
      const thickGradient =
        primaryTip === "thick"
          ? state.currentItemInkGradient
          : state.whiteboardPenTips?.thick?.gradient;
      const settings = {
        viewport: innerWidth,
        visible:
          !html.hasAttribute("data-fc-office-fullscreen") &&
          !document.querySelector(panelSelector) &&
          !(projection() && state.toolbarHidden),
        collapsed: !!state.toolbarHidden,
        collapseEnabled: !projection() && !!state.toolbarCollapseEnabled,
        reversed: !!state.toolbarReversed,
        viewMode: !!state.viewModeEnabled,
        multi: state.multiStroke !== false,
        fine:
          colorToHex(
            primaryTip === "fine"
              ? state.currentItemStrokeColor
              : state.whiteboardPenTips?.fine?.color || "#d71e1e",
          ) || "#d71e1e",
        thick:
          colorToHex(
            primaryTip === "thick"
              ? state.currentItemStrokeColor
              : state.whiteboardPenTips?.thick?.color || "#26c255",
          ) || "#26c255",
        fineGradient: fineGradient
          ? nativeInkPalettes[fineGradient]
          : undefined,
        thickGradient: thickGradient
          ? nativeInkPalettes[thickGradient]
          : undefined,
        dual: !!state.whiteboardDualPen,
        items,
        controls: snapshot,
      };
      const next = JSON.stringify(settings);
      if (previous === next) {
        return;
      }
      previous = next;
      void toolbar
        .synchronize(settings)
        .then(() => {
          if (!stopped) {
            html.classList.add("fc-android-toolbar");
          }
        })
        .catch((error) => console.error("Native toolbar state", error));
    };
    const schedule = () => {
      if (!frame) {
        frame = requestAnimationFrame(sync);
      }
    };
    const listener = toolbar.addListener("action", ({ id, scroll }) => {
      const root = find();
      if (stopped || !root) {
        return;
      }
      const drawing = root.querySelector<HTMLElement>(".fc-drawing-tools");
      if (drawing) {
        drawing.scrollLeft =
          getComputedStyle(drawing).direction === "rtl"
            ? scroll - drawing.scrollWidth + drawing.clientWidth
            : scroll;
      }
      buttonFor(root, id)?.click();
    });
    activate.current = () => {
      void listener
        .then(() => (stopped ? undefined : toolbar.activate()))
        .catch((error) => console.error("Native toolbar activation", error));
    };
    const stop = api.onChange((_elements, state) => {
      const key = JSON.stringify([
        state.toolbarHidden,
        state.toolbarCollapseEnabled,
        state.toolbarReversed,
        state.viewModeEnabled,
        state.multiStroke,
        state.whiteboardToolbarText,
        state.currentItemStrokeColor,
        state.currentItemInkGradient,
        state.whiteboardPenTip,
        state.whiteboardPenTips,
        state.whiteboardDualPen,
      ]);
      if (key !== stateKey) {
        stateKey = key;
        schedule();
      }
    });
    const watchToolbar = new MutationObserver(schedule);
    const toolbarSelector = ".fc-unified-toolbar";
    const relevant = `${toolbarSelector}, ${panelSelector}`;
    const observer = new MutationObserver((changes) => {
      if (
        changes.some(
          ({ type, target, addedNodes, removedNodes }) =>
            target === html ||
            (type === "attributes" &&
              target instanceof HTMLElement &&
              target.matches(".fcboard, .MuiModal-root, [aria-modal]")) ||
            (type === "childList" &&
              [...addedNodes, ...removedNodes].some(
                (node) =>
                  node instanceof HTMLElement &&
                  (node.matches(relevant) || !!node.querySelector(relevant)),
              )),
        )
      ) {
        schedule();
      }
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-modal", "class"],
    });
    observer.observe(html, {
      attributes: true,
      attributeFilter: ["data-fc-office-fullscreen"],
    });
    window.addEventListener("resize", schedule);
    void listener
      .then(schedule)
      .catch((error) => console.error("Native toolbar actions", error));
    return () => {
      stopped = true;
      activate.current = () => {};
      cancelAnimationFrame(frame);
      observer.disconnect();
      watchToolbar.disconnect();
      stop();
      window.removeEventListener("resize", schedule);
      html.classList.remove("fc-android-toolbar");
      void listener.then((binding) => binding.remove()).catch(() => {});
    };
  }, [api]);
  useEffect(() => {
    if (presented) {
      activate.current();
    }
  }, [api, presented]);
  return null;
};
