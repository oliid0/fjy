import { useEffect } from "react";
import { t } from "@fcboard/fcboard/i18n";
import { requestResourceControl } from "@fcboard/fcboard/interactiveResourceControls";
import { calculatorResourceId } from "@fcboard/fcboard/interactiveHtml";

import { classroomCommands } from "./commands";
import { closeToolWindow, openToolWindow, toolWindows } from "./toolWindows";

export const Calculator = () => {
  useEffect(() => {
    const target = (args: Record<string, unknown>) => {
      return toolWindows().find(
        (item) =>
          item.resource.id === calculatorResourceId &&
          (args.id === undefined || item.id === args.id),
      );
    };
    const operate = (args: Record<string, unknown>, click: boolean) => {
      const object = target(args);
      if (!object) {
        throw new Error(t("fcboard.this_board_action_is_unavailable"));
      }
      if (
        click &&
        (typeof args.version !== "string" || typeof args.control !== "string")
      ) {
        throw new Error(t("fcboard.invalid_style_parameters"));
      }
      const { id, resource } = object;
      const current = () => toolWindows().some((item) => item.id === id);
      const action = click
        ? {
            type: "click" as const,
            version: args.version as string,
            control: args.control as string,
          }
        : { type: "inspect" as const };
      const signal =
        args.signal instanceof AbortSignal ? args.signal : undefined;
      return requestResourceControl(
        { id, surface: "whiteboard", html: resource.html },
        action,
        { signal, current },
      );
    };
    const stops = [
      classroomCommands.register(
        "tools.calculator",
        "Open or reuse a floating calculator across boards. args.open=false closes its window, optional args.id identifies the window. calculator.inspect/press operate its actual keys.",
        async (args) => {
          if (args.open !== undefined && typeof args.open !== "boolean") {
            throw new Error(t("fcboard.invalid_style_parameters"));
          }
          const object = target(args);
          if (args.id && !object) {
            throw new Error(t("fcboard.this_board_action_is_unavailable"));
          }
          if (args.open === false) {
            if (object) {
              closeToolWindow(object.id);
            }
            return { open: false };
          }
          const result = object
            ? { ids: [object.id] }
            : openToolWindow({
                id: calculatorResourceId,
                title: t("fcboard.calculator"),
                html: "",
              });
          return { open: true, ...(result as { ids: string[] }) };
        },
      ),
      classroomCommands.register(
        "calculator.inspect",
        "Read the visible calculator's actual keys, display and version. Optional args.id identifies its window.",
        (args) => operate(args, false),
      ),
      classroomCommands.register(
        "calculator.press",
        "Press an actual calculator key from calculator.inspect; args.version/control required, optional args.id identifies its window.",
        (args) => operate(args, true),
      ),
    ];
    return () => stops.forEach((stop) => stop());
  }, []);
  return null;
};
