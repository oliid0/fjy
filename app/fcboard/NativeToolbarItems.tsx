import { useEffect, useState } from "react";
import { ToolbarExtras } from "@fcboard/fcboard";
import { FactoryIcon } from "@fcboard/fcboard/components/FactoryIcon";
import { t } from "@fcboard/fcboard/i18n";
import {
  toolbarItems,
  useToolbarItems,
} from "@fcboard/fcboard/toolbarPreferences";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { classroomCommands } from "./commands";
import { FloatingToolPanel } from "./FloatingToolPanel";
import { TransientMessage } from "./TransientMessage";
import { RollCall } from "./RollCall";

type StickyNote = { id: string; text: string };
const noteStorage = "fcboard.sticky-notes";
const loadNotes = (): StickyNote[] => {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(noteStorage) || "[]",
    );
    return Array.isArray(value)
      ? value.filter(
          (note) =>
            typeof note?.id === "string" && typeof note.text === "string",
        )
      : [];
  } catch {
    return [];
  }
};

const controls = ["rollcall", "sticky", "period"] as const;
/** The remaining x.apk entries use the existing real scene/file/resource paths. */
export const NativeToolbarItems = ({ api }: { api: FcboardImperativeAPI }) => {
  const selected = useToolbarItems();
  const [pointMode, setPointMode] = useState(() => ({
    multi: api.getAppState().multiStroke !== false,
    document: !!classroomCommands.read("document"),
  }));
  useEffect(() => {
    const refresh = () => {
      const multi = api.getAppState().multiStroke !== false;
      const document = !!classroomCommands.read("document");
      setPointMode((old) =>
        old.multi === multi && old.document === document
          ? old
          : { multi, document },
      );
    };
    const stops = [
      api.onChange(refresh),
      classroomCommands.watch("document", refresh),
    ];
    refresh();
    return () => stops.forEach((stop) => stop());
  }, [api]);
  const [notes, setNotes] = useState(loadNotes);
  const [error, setError] = useState("");
  useEffect(() => {
    try {
      if (notes.length) {
        localStorage.setItem(noteStorage, JSON.stringify(notes));
      } else {
        localStorage.removeItem(noteStorage);
      }
    } catch (failure) {
      setError(String(failure));
    }
  }, [notes]);
  const open = async (id: typeof controls[number]) => {
    setError("");
    window.dispatchEvent(new Event("fcboard:toolbox-close"));
    try {
      if (id === "rollcall") {
        await classroomCommands.execute({ name: "tools.rollcall" });
      } else if (id === "period") {
        await classroomCommands.execute({
          name: "resources.use",
          args: { id: "chemistry:str_periodic_table" },
        });
      } else {
        const id = crypto.randomUUID();
        setNotes((current) => [...current, { id, text: "" }]);
      }
    } catch (failure) {
      setError(String(failure));
    }
  };
  const button = (id: typeof controls[number]) => (
    <button
      key={id}
      type="button"
      data-close-insert
      data-native-tool={id}
      onClick={() => void open(id)}
    >
      <FactoryIcon name={toolbarItems[id].icon} />
      <span>{t(`fcboard.${toolbarItems[id].label}`)}</span>
    </button>
  );
  return (
    <>
      <ToolbarExtras toolId="multi">
        <button
          type="button"
          data-menu-toggle
          aria-label={t(
            pointMode.multi
              ? "fcboard.multi_touch_writing"
              : "fcboard.single_touch_writing",
          )}
          aria-pressed={pointMode.multi}
          disabled={pointMode.document}
          onClick={() =>
            api.updateScene({
              appState: {
                multiStroke: !pointMode.multi,
                ...(!pointMode.multi
                  ? { currentItemInkAssist: undefined }
                  : {}),
              },
            })
          }
        >
          <FactoryIcon name={pointMode.multi ? "multi" : "single"} />
          <span>{t(pointMode.multi ? "fcboard.multi" : "fcboard.single")}</span>
        </button>
      </ToolbarExtras>
      <ToolbarExtras placement="insert">
        {controls.filter((id) => !selected.includes(id)).map(button)}
      </ToolbarExtras>
      {controls.map((id) => (
        <ToolbarExtras key={id} toolId={id}>
          {button(id)}
        </ToolbarExtras>
      ))}
      {notes.map(({ id, text }) => (
        <FloatingToolPanel
          key={id}
          width={134}
          title={t("fcboard.sticky_notes")}
          className="fc-sticky-note"
          onClose={() =>
            setNotes((current) => current.filter((note) => note.id !== id))
          }
        >
          <textarea
            aria-label={t("fcboard.sticky_notes")}
            value={text}
            onChange={(event) => {
              const value = event.target.value;
              setNotes((current) =>
                current.map((note) =>
                  note.id === id ? { ...note, text: value } : note,
                ),
              );
            }}
          />
        </FloatingToolPanel>
      ))}
      <RollCall />
      <TransientMessage message={error} role="alert" />
    </>
  );
};
