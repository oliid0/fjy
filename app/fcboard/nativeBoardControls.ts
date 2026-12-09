import { colorToHex } from "@fcboard/common";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

const toolbarSelector = ".fc-unified-toolbar";
const groupSelectors = [
  ".fc-toolbar-leading",
  ".fc-drawing-tools",
  ".fc-toolbar-trailing",
  ".fc-board-controls",
];
const presented = "data-fc-native-presented";
type Bounds = [number, number, number, number];
export type BoardControlAction = {
  owner: string;
  id: string;
  scroll?: number;
};
export type BoardControlLayout = {
  owner: string;
  viewport: number;
  surfaces: { bounds: Bounds; navigation: boolean; radius: number }[];
  track?: { bounds: Bounds; width: number; initial: number };
  buttons: {
    id: string;
    bounds: Bounds;
    scope: "toolbar" | "drawing";
    label: string;
    text: string;
    textBounds?: Bounds;
    icon: string;
    iconBounds?: Bounds;
    color: string;
    background: string;
    radius: number;
    fontSize: number;
    fontWeight: number;
    rtl: boolean;
    labelShift: number;
    labelDuration: number;
    enabled: boolean;
  }[];
};

const boardElement = (owner: string) =>
  document.querySelector(`.fcboard[data-fcboard-id="${owner}"]`);

const bounds = ({ left, top, right, bottom }: DOMRect): Bounds => [
  left,
  top,
  right,
  bottom,
];

const androidColor = (value: string, fallback: string) => {
  const hex = colorToHex(value);
  return hex?.length === 9
    ? `#${hex.slice(7)}${hex.slice(1, 7)}`
    : hex || fallback;
};

const toolbarIcon = (
  button: HTMLButtonElement,
  color: string,
  origin: DOMRect,
) => {
  const icons = Array.from(button.querySelectorAll("svg"));
  const frame = button.querySelector(".fc-pen-icon") ?? icons[0];
  if (!frame) {
    return { icon: "" };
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
    iconBounds: localBounds(frameRect, origin),
  };
};

const localBounds = (rect: DOMRect, origin: DOMRect): Bounds => [
  rect.left - origin.left,
  rect.top - origin.top,
  rect.right - origin.left,
  rect.bottom - origin.top,
];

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
  const mark = (
    toolbar: Element | undefined,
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
  const layout = (toolbar?: Element) => {
    const track = toolbar?.querySelector<HTMLElement>(".fc-drawing-tools");
    const scrollable = track && track.scrollWidth > track.clientWidth;
    const trackBounds = scrollable ? track.getBoundingClientRect() : undefined;
    const physicalScroll =
      trackBounds && getComputedStyle(track!).direction === "rtl"
        ? track!.scrollWidth - track!.clientWidth + track!.scrollLeft
        : track?.scrollLeft || 0;
    const controls: BoardControlLayout["buttons"] = [];
    anchors.clear();
    for (const button of toolbar?.querySelectorAll<HTMLButtonElement>(
      "button",
    ) ?? []) {
      if (
        button.closest(
          '[role="dialog"], [role="menu"], [role="listbox"], .fc-insert-tools, .fc-material-menu',
        )
      ) {
        continue;
      }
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
      const scrolls = !!trackBounds && track!.contains(button);
      const position = bounds(rect);
      if (scrolls) {
        position[0] += physicalScroll - trackBounds.left;
        position[2] += physicalScroll - trackBounds.left;
        position[1] -= trackBounds.top;
        position[3] -= trackBounds.top;
      }
      const label = Array.from(button.children).find(
        (child) =>
          child instanceof HTMLElement &&
          !child.classList.contains("ToolIcon__icon") &&
          child.textContent?.trim() &&
          getComputedStyle(child).display !== "none",
      );
      const text = label?.textContent?.trim() || "";
      const labelStyle = getComputedStyle(label ?? button);
      controls.push({
        id,
        bounds: position,
        scope: scrolls ? "drawing" : "toolbar",
        label: button.getAttribute("aria-label") || button.title || text,
        text,
        textBounds: label && localBounds(label.getBoundingClientRect(), rect),
        ...toolbarIcon(button, style.color, rect),
        color: androidColor(labelStyle.color || style.color, "#010101"),
        background: androidColor(style.backgroundColor, "#00000000"),
        radius: Number.parseFloat(style.borderTopLeftRadius) || 0,
        fontSize: Number.parseFloat(labelStyle.fontSize) || 7,
        fontWeight: Number.parseInt(labelStyle.fontWeight, 10) || 400,
        rtl: labelStyle.direction === "rtl",
        labelShift: window.matchMedia?.("(prefers-reduced-motion: reduce)")
          .matches
          ? 0
          : Number.parseFloat(
              labelStyle.getPropertyValue("--fc-label-shift"),
            ) || 0,
        labelDuration:
          Number.parseFloat(labelStyle.getPropertyValue("--fc-label-time")) ||
          0,
        enabled: !button.disabled,
      });
    }
    return {
      owner: api.id,
      viewport: innerWidth,
      surfaces: groupSelectors.flatMap((selector) => {
        const group = toolbar?.querySelector(selector);
        const rect = group?.getBoundingClientRect();
        return rect?.width && rect.height
          ? [
              {
                bounds: bounds(rect),
                navigation: selector === ".fc-board-controls",
                radius:
                  Number.parseFloat(
                    getComputedStyle(group!).borderTopLeftRadius,
                  ) || 0,
              },
            ]
          : [];
      }),
      track: trackBounds && {
        bounds: bounds(trackBounds),
        width: track!.scrollWidth,
        initial: physicalScroll,
      },
      buttons: controls,
    };
  };
  const publish = (next: BoardControlLayout, toolbar?: Element) => {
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
          mark(toolbar, new Set(next.buttons.map(({ id }) => id)));
        }
      })
      .catch(() => {
        if (stamp === revision) {
          previous = "";
          mark(undefined, new Set());
        }
      });
  };
  return {
    presented: () => delivery,
    sync: (visible: boolean) => {
      const toolbar = visible
        ? boardElement(api.id)?.querySelector(toolbarSelector)
        : undefined;
      publish(layout(toolbar ?? undefined), toolbar ?? undefined);
    },
    handle: ({ owner, id, scroll }: BoardControlAction) => {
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
      button.click();
    },
    dispose: () => {
      closed = true;
      mark(undefined, new Set());
      publish(layout());
    },
  };
};
