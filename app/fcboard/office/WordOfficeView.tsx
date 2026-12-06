import { useEffect, useRef, useState } from "react";
import { DocxEditor } from "@eigenpal/docx-editor-react";
import { t } from "@fcboard/fcboard/i18n";

import "@eigenpal/docx-editor-react/styles.css";

import { OfficeControlIcon } from "./OfficeControlIcon";
import { officeEditorIcon } from "./officeEditorIcons";

import type { DocxEditorRef } from "@eigenpal/docx-editor-react";
import type { ReactNode } from "react";

const toolbarSelector =
  '[data-testid="editor-toolbar"], .docx-responsive-toolbar';

const placeToolbarMenus = (host: HTMLElement) => {
  let trigger: Element | null = null;
  let update = 0;
  const positions = new WeakMap<HTMLElement, { x: number; y: number }>();
  const position = () => {
    update = 0;
    const frame = host.getBoundingClientRect();
    for (const toolbar of host.querySelectorAll(toolbarSelector)) {
      const floating = '[style*="position: fixed"]';
      for (const popup of toolbar.querySelectorAll<HTMLElement>(floating)) {
        if (popup.parentElement?.closest(floating)) {
          continue;
        }
        const opener = popup.previousElementSibling?.matches(
          "button, [role='button']",
        )
          ? popup.previousElementSibling
          : trigger && toolbar.contains(trigger)
          ? trigger
          : null;
        if (!opener || !popup.offsetWidth || !popup.offsetHeight) {
          continue;
        }
        const anchor = opener.getBoundingClientRect();
        const maxHeight = `${Math.max(48, frame.bottom - anchor.bottom - 8)}px`;
        if (popup.style.maxHeight !== maxHeight) {
          popup.style.maxHeight = maxHeight;
        }
        if (
          popup.scrollHeight > popup.clientHeight &&
          popup.style.overflowY !== "auto"
        ) {
          popup.style.overflowY = "auto";
        }
        const box = popup.getBoundingClientRect();
        const prior = positions.get(popup) || { x: 0, y: 0 };
        const scaleX = box.width / popup.offsetWidth || 1;
        const scaleY = box.height / popup.offsetHeight || 1;
        const left = Math.max(
          frame.left + 4,
          Math.min(anchor.left, frame.right - box.width - 4),
        );
        const top = anchor.bottom + 3;
        const x = Math.round(prior.x + (left - box.left) / scaleX);
        const y = Math.round(prior.y + (top - box.top) / scaleY);
        if (x !== prior.x || y !== prior.y) {
          positions.set(popup, { x, y });
          popup.style.translate = `${x}px ${y}px`;
        }
      }
    }
  };
  const schedule = () => {
    if (!update) {
      update = requestAnimationFrame(position);
    }
  };
  const focusMenu = (event: Event) => {
    const target = (event.target as Element).closest?.(
      "button, [role='button']",
    );
    if (target?.closest(toolbarSelector)) {
      trigger = target;
      schedule();
    }
  };
  const observer = new MutationObserver(schedule);
  observer.observe(host, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["style"],
  });
  const resize = new ResizeObserver(schedule);
  resize.observe(host);
  host.addEventListener("click", focusMenu, true);
  return () => {
    observer.disconnect();
    resize.disconnect();
    host.removeEventListener("click", focusMenu, true);
    cancelAnimationFrame(update);
  };
};

export const WordOfficeView = ({
  file,
  dark,
  themeButton,
  commentsOpen,
  onCommentsChange,
  onSave,
  registerDraft,
  onError,
  onActivity,
}: {
  file: Blob;
  dark: boolean;
  themeButton: ReactNode;
  commentsOpen: boolean;
  onCommentsChange: (open: boolean) => void;
  onSave: (value: Blob) => void;
  registerDraft: (flush?: () => Promise<Blob | undefined>) => void;
  onError: (error: Error) => void;
  onActivity: () => void;
}) => {
  const [mode, setMode] = useState<"viewing" | "editing" | "suggesting">(
    "viewing",
  );
  const editor = useRef<DocxEditorRef>(null);
  const host = useRef<HTMLDivElement>(null);
  const dirty = useRef(false);
  useEffect(() => {
    if (host.current) {
      return placeToolbarMenus(host.current);
    }
  }, []);
  useEffect(() => {
    registerDraft(async () => {
      if (!dirty.current) {
        return;
      }
      const buffer = await editor.current?.save();
      if (!buffer) {
        throw new Error(t("fcboard.could_not_capture_document"));
      }
      return new Blob([buffer]);
    });
    return () => registerDraft();
  }, [registerDraft]);
  return (
    <div
      ref={host}
      className="fc-word-office"
      onScrollCapture={onActivity}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <DocxEditor
        className="fc-word-editor"
        ref={editor}
        documentBuffer={file}
        mode={mode}
        onModeChange={setMode}
        renderLogo={() => (
          <label className="fc-word-mode">
            {mode === "viewing" ? (
              <img src={officeEditorIcon("eye-closed")} alt="" />
            ) : (
              <OfficeControlIcon name="annotate" />
            )}
            <select
              aria-label={t("labels.viewMode")}
              title={
                mode === "viewing" ? t("labels.viewMode") : t("buttons.edit")
              }
              value={mode}
              onChange={(event) => setMode(event.target.value as typeof mode)}
            >
              <option value="viewing">{t("labels.viewMode")}</option>
              <option value="editing">{t("buttons.edit")}</option>
              <option value="suggesting">
                {t("fcboard.office_word_suggesting")}
              </option>
            </select>
          </label>
        )}
        commentsSidebarOpen={commentsOpen}
        onCommentsSidebarOpenChange={onCommentsChange}
        showFileOpen={false}
        showHelpMenu={false}
        showOutlineButton={false}
        colorMode={dark ? "dark" : "light"}
        renderTitleBarRight={() => themeButton}
        onEditorViewReady={onActivity}
        onError={onError}
        onSave={(content) => onSave(new Blob([content]))}
        onChange={() => {
          dirty.current = true;
          onActivity();
        }}
        loadingIndicator={<div role="status">{t("fcboard.processing")}</div>}
      />
    </div>
  );
};
