import { t } from "@fcboard/fcboard/i18n";

import type { AppState, FcboardImperativeAPI } from "@fcboard/fcboard/types";

const toolbarSelector = ".fc-unified-toolbar";
const toolboxSelector = ".fc-combined-toolbox";
const groupSelectors = [
  ".fc-toolbar-leading",
  ".fc-drawing-tools",
  ".fc-toolbar-trailing",
  ".fc-board-controls",
];
const presented = "data-fc-native-presented";
type Bounds = [number, number, number, number];
type Action = "activate" | "settings" | "width" | "size" | "stroke" | "region";
export type BoardControlAction = {
  owner: string;
  id: string;
  action: Action;
  value?: number;
  scroll?: number;
};
export type BoardControlLayout = {
  owner: string;
  viewport: number;
  surfaces: { bounds: Bounds; navigation: boolean }[];
  track?: { bounds: Bounds; width: number; initial: number };
  toolbox?: { bounds: Bounds; height: number };
  buttons: {
    id: string;
    panel?: string;
    bounds: Bounds;
    scope: "toolbar" | "drawing" | "toolbox";
    label: string;
    text: string;
    icon: string;
    iconWidth: number;
    iconHeight: number;
    fontSize: number;
    selected: boolean;
    enabled: boolean;
  }[];
  penWidth: number;
  eraserSize: number;
  eraserMode: string;
  labels: Record<string, string>;
};

const boardElement = (owner: string) =>
  document.querySelector(`.fcboard[data-fcboard-id="${owner}"]`);

const bounds = ({ left, top, right, bottom }: DOMRect): Bounds => [
  left,
  top,
  right,
  bottom,
];

const toolbarIcon = (button: HTMLButtonElement, color: string) => {
  const icons = Array.from(button.querySelectorAll("svg"));
  const frame = button.querySelector(".fc-pen-icon") ?? icons[0];
  if (!frame) {
    return { icon: "", iconWidth: 0, iconHeight: 0 };
  }
  const frameRect = frame.getBoundingClientRect();
  const layers = icons.map((icon) => {
    const copy = icon.cloneNode(true) as SVGElement;
    const rect = icon.getBoundingClientRect();
    copy.removeAttribute("class");
    copy.removeAttribute("style");
    copy.setAttribute("x", String(rect.left - frameRect.left));
    copy.setAttribute("y", String(rect.top - frameRect.top));
    copy.setAttribute("width", String(rect.width));
    copy.setAttribute("height", String(rect.height));
    for (const node of [copy, ...copy.querySelectorAll("[stroke],[fill]")]) {
      for (const attr of ["stroke", "fill"]) {
        if (node.getAttribute(attr) === "currentColor") {
          node.setAttribute(attr, color);
        }
      }
    }
    const tip = getComputedStyle(icon)
      .getPropertyValue("--fc-pen-color")
      .trim();
    if (tip && !icon.querySelector("linearGradient")) {
      copy.querySelector("path")?.setAttribute("fill", tip);
    }
    return copy.outerHTML;
  });
  const { width: iconWidth, height: iconHeight } = frameRect;
  return {
    icon: `<svg xmlns="http://www.w3.org/2000/svg" width="${iconWidth}" height="${iconHeight}" fill="${color}">${layers.join(
      "",
    )}</svg>`,
    iconWidth,
    iconHeight,
  };
};

export const createNativeBoardControls = (
  api: FcboardImperativeAPI,
  update: (layout: BoardControlLayout) => Promise<void>,
) => {
  let previous = "";
  let delivery = Promise.resolve();
  let revision = 0;
  let closed = false;
  let nextId = 0;
  const ids = new WeakMap<HTMLButtonElement, string>();
  const anchors = new Map<string, HTMLButtonElement>();
  const marked = new Map<HTMLButtonElement, [string | null, string | null]>();
  let markedToolbar: Element | undefined;
  let markedToolbox: Element | undefined;
  const mark = (
    toolbar: Element | undefined,
    toolbox: Element | undefined,
    controls: ReadonlySet<string>,
  ) => {
    for (const [button, [aria, tab]] of marked) {
      if (!controls.has(ids.get(button)!)) {
        button.removeAttribute(presented);
        for (const [key, value] of [
          ["aria-hidden", aria],
          ["tabindex", tab],
        ] as const) {
          if (value === null) {
            button.removeAttribute(key);
          } else {
            button.setAttribute(key, value);
          }
        }
        marked.delete(button);
      }
    }
    if (markedToolbar !== toolbar) {
      markedToolbar?.removeAttribute(presented);
      toolbar?.setAttribute(presented, "");
      markedToolbar = toolbar;
    }
    if (markedToolbox !== toolbox) {
      markedToolbox?.removeAttribute(presented);
      toolbox?.setAttribute(presented, "");
      markedToolbox = toolbox;
    }
    for (const id of controls) {
      const button = anchors.get(id);
      if (button && !marked.has(button)) {
        marked.set(button, [
          button.getAttribute("aria-hidden"),
          button.getAttribute("tabindex"),
        ]);
        button.setAttribute(presented, "");
        button.setAttribute("aria-hidden", "true");
        button.tabIndex = -1;
      }
    }
  };
  const layout = (
    state: AppState,
    toolbar: Element | undefined,
    toolbox: HTMLElement | undefined,
    eraserSize: number,
  ) => {
    const track = toolbar?.querySelector<HTMLElement>(".fc-drawing-tools");
    const scrollable = track && track.scrollWidth > track.clientWidth;
    const trackBounds = scrollable ? track.getBoundingClientRect() : undefined;
    const physicalScroll =
      trackBounds && getComputedStyle(track!).direction === "rtl"
        ? track!.scrollWidth - track!.clientWidth + track!.scrollLeft
        : track?.scrollLeft || 0;
    const controls: BoardControlLayout["buttons"] = [];
    const toolboxBounds = toolbox?.getBoundingClientRect();
    anchors.clear();
    for (const button of [
      ...(toolbar?.querySelectorAll<HTMLButtonElement>("button") ?? []),
      ...(toolbox?.querySelectorAll<HTMLButtonElement>("button") ?? []),
    ]) {
      const style = getComputedStyle(button);
      const rect = button.getBoundingClientRect();
      if (
        style.display === "none" ||
        style.visibility !== "visible" ||
        !rect.width ||
        !rect.height
      ) {
        continue;
      }
      let id = ids.get(button);
      if (!id) {
        id = String(++nextId);
        ids.set(button, id);
      }
      anchors.set(id, button);
      const inToolbox = !!toolbox?.contains(button);
      const scrolls = !!trackBounds && track!.contains(button);
      const position = bounds(rect);
      if (scrolls) {
        position[0] += physicalScroll - trackBounds.left;
        position[2] += physicalScroll - trackBounds.left;
        position[1] -= trackBounds.top;
        position[3] -= trackBounds.top;
      }
      if (inToolbox && toolbox && toolboxBounds) {
        position[0] -= toolboxBounds.left;
        position[2] -= toolboxBounds.left;
        position[1] += toolbox.scrollTop - toolboxBounds.top;
        position[3] += toolbox.scrollTop - toolboxBounds.top;
      }
      const label = Array.from(button.children).find(
        (child) =>
          child instanceof HTMLElement &&
          child.textContent?.trim() &&
          getComputedStyle(child).display !== "none",
      );
      const text = label?.textContent?.trim() || "";
      controls.push({
        id,
        panel: button.dataset.nativeBoardControl,
        bounds: position,
        scope: inToolbox ? "toolbox" : scrolls ? "drawing" : "toolbar",
        label: button.getAttribute("aria-label") || button.title || text,
        text,
        ...toolbarIcon(button, style.color),
        fontSize:
          Number.parseFloat(getComputedStyle(label ?? button).fontSize) || 7,
        selected: button.classList.contains("ToolIcon--selected"),
        enabled: !button.disabled,
      });
    }
    return {
      owner: api.id,
      viewport: innerWidth,
      surfaces: groupSelectors.flatMap((selector) => {
        const rect = toolbar?.querySelector(selector)?.getBoundingClientRect();
        return rect?.width && rect.height
          ? [
              {
                bounds: bounds(rect),
                navigation: selector === ".fc-board-controls",
              },
            ]
          : [];
      }),
      track: trackBounds && {
        bounds: bounds(trackBounds),
        width: track!.scrollWidth,
        initial: physicalScroll,
      },
      toolbox: toolboxBounds && {
        bounds: bounds(toolboxBounds),
        height: toolbox!.scrollHeight,
      },
      buttons: controls,
      penWidth: state.currentItemStrokeWidth,
      eraserSize,
      eraserMode: state.eraserMode || "stroke",
      labels: {
        width: t("labels.strokeWidth"),
        size: t("fcboard.eraser_sizes"),
        stroke: t("fcboard.erase_part_of_a_stroke"),
        region: t("fcboard.erase_entire_object"),
        settings: t("labels.more_options"),
      },
    };
  };
  const publish = (
    next: BoardControlLayout,
    toolbar?: Element,
    toolbox?: Element,
  ) => {
    const signature = JSON.stringify(next);
    if (previous === signature) {
      return;
    }
    previous = signature;
    const stamp = ++revision;
    delivery = delivery
      .then(() => (stamp === revision ? update(next) : undefined))
      .then(() => {
        if (!closed && stamp === revision) {
          mark(toolbar, toolbox, new Set(next.buttons.map(({ id }) => id)));
        }
      })
      .catch(() => {
        if (stamp === revision) {
          previous = "";
          mark(undefined, undefined, new Set());
        }
      });
  };
  return {
    presented: () => delivery,
    sync: (state: AppState, visible: boolean, eraserSize: number) => {
      const board = visible ? boardElement(api.id) : undefined;
      const toolbar = board?.querySelector(toolbarSelector) ?? undefined;
      const toolbox =
        board?.querySelector<HTMLElement>(toolboxSelector) ?? undefined;
      publish(layout(state, toolbar, toolbox, eraserSize), toolbar, toolbox);
    },
    handle: ({ owner, id, action, value, scroll }: BoardControlAction) => {
      const button = anchors.get(id);
      if (
        owner !== api.id ||
        closed ||
        !button?.isConnected ||
        button.disabled
      ) {
        return;
      }
      const track = button.closest<HTMLElement>(".fc-drawing-tools");
      if (track && scroll !== undefined) {
        track.scrollLeft =
          getComputedStyle(track).direction === "rtl"
            ? scroll - track.scrollWidth + track.clientWidth
            : scroll;
      }
      const toolbox = button.closest<HTMLElement>(toolboxSelector);
      if (toolbox && scroll !== undefined) {
        toolbox.scrollTop = scroll;
      }
      const tool = button.dataset.nativeBoardControl;
      if (action === "settings" || !tool) {
        button.click();
        return;
      }
      if (action === "activate") {
        button.setAttribute("data-fc-native-basic", "");
        try {
          button.click();
        } finally {
          button.removeAttribute("data-fc-native-basic");
        }
      } else if (tool === "pen" && action === "width" && value !== undefined) {
        api.updateScene({ appState: { currentItemStrokeWidth: value } });
      } else if (
        tool === "eraser" &&
        action === "size" &&
        value !== undefined
      ) {
        api.updateScene({ appState: { eraserSize: value } });
      } else if (
        tool === "eraser" &&
        (action === "stroke" || action === "region")
      ) {
        api.updateScene({ appState: { eraserMode: action } });
      }
    },
    dispose: () => {
      closed = true;
      mark(undefined, undefined, new Set());
      publish(layout(api.getAppState(), undefined, undefined, 60));
    },
  };
};
