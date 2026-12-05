import { useEffect, useRef, useState } from "react";
import { t, useI18n } from "@fcboard/fcboard/i18n";
import { getDataURL } from "@fcboard/fcboard/data/blob";
import { Capacitor } from "@capacitor/core";

import { MarkdownFind } from "./MarkdownFind";
import { mountMarkdownContextMenu } from "./markdownContextMenu";
import { Classroom } from "./native";
import { officeEditorIcon } from "./officeEditorIcons";
import search from "./office-icons/pdf/search.svg?url";
import moon from "./office-icons/pdf/moon.svg?url";
import bulb from "./office-icons/pdf/bulb.svg?url";
import strike from "./office-icons/spreadsheet/strike.svg?url";

import type Vditor from "vditor";
import type { ReactNode } from "react";

const MAX_MARKDOWN_IMAGE_BYTES = 8 * 1024 * 1024;
const MARKDOWN_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
];

const pasteContent = async () => {
  const content = new DataTransfer();
  if (Capacitor.getPlatform() === "android") {
    const { text, html, image } = await Classroom.readDocumentClipboard();
    if (text) {
      content.setData("text/plain", text);
    }
    if (html) {
      content.setData("text/html", html);
    }
    if (image && MARKDOWN_IMAGE_TYPES.includes(image.mime)) {
      const bytes = Uint8Array.from(atob(image.data), (char) =>
        char.charCodeAt(0),
      );
      content.items.add(
        new File([bytes], `clipboard.${image.mime.split("/")[1]}`, {
          type: image.mime,
        }),
      );
    }
    return content;
  }
  if (!navigator.clipboard?.read) {
    const text = await navigator.clipboard.readText();
    if (text) {
      content.setData("text/plain", text);
    }
    return content;
  }
  let imageBytes = 0;
  for (const item of await navigator.clipboard.read()) {
    for (const type of ["text/plain", "text/html"]) {
      if (item.types.includes(type)) {
        content.setData(type, await (await item.getType(type)).text());
      }
    }
    const image = item.types.find((type) =>
      MARKDOWN_IMAGE_TYPES.includes(type),
    );
    if (image) {
      const blob = await item.getType(image);
      imageBytes += blob.size;
      if (imageBytes > MAX_MARKDOWN_IMAGE_BYTES) {
        throw new Error("Clipboard image is too large");
      }
      content.items.add(
        new File([blob], `clipboard.${image.split("/")[1]}`, { type: image }),
      );
    }
  }
  return content;
};
const toolbarGlyph = (src: string) =>
  `<span class="fc-editor-icon" aria-hidden="true" style="-webkit-mask-image:url('${src}');mask-image:url('${src}')"></span>`;
const editorGlyph = (name: string) => toolbarGlyph(officeEditorIcon(name));
const glyphItem = (name: string) => ({
  name,
  icon: name === "strike" ? toolbarGlyph(strike) : editorGlyph(name),
});

const layout = `
  ::highlight(fc-markdown-find) { background:#ffe48a; color:#17243c; }
  ::highlight(fc-markdown-current) { background:#ffad35; color:#161616; }
  html, body, #editor { height:100%; margin:0; }
  #editor { display:flex; flex-direction:column; box-sizing:border-box; border:0; }
  .vditor-content { flex:1; min-height:0; }
  .vditor-toolbar { order:1; border-top:1px solid var(--border-color); border-bottom:0; }
  .vditor-toolbar__item .vditor-hint { top:auto; bottom:100%; max-height:50vh; overflow:auto; }
  .vditor-toolbar__item .vditor-panel--arrow::before { display:none; }
  .fc-editor-icon { display:inline-block; width:16px; height:16px; vertical-align:middle; -webkit-mask-position:center; -webkit-mask-repeat:no-repeat; -webkit-mask-size:contain; mask-position:center; mask-repeat:no-repeat; mask-size:contain; background:currentColor; }
  .fc-markdown-context { position:fixed; z-index:10000; width:min(212px,calc(100vw - 8px)); max-height:calc(100vh - 8px); overflow:auto; padding:4px 0; box-sizing:border-box; border:1px solid var(--border-color); border-radius:6px; box-shadow:0 3px 10px #0003; background:var(--second-bg-color,#fff); color:var(--front-color,#242932); font:13px/1.5 system-ui,sans-serif; }
  .fc-markdown-context[hidden] { display:none; }
  .fc-markdown-context button { display:flex; align-items:center; gap:8px; width:100%; min-height:29px; padding:3px 10px; border:0; background:transparent; color:inherit; font:inherit; text-align:start; cursor:pointer; }
  .fc-markdown-context button:is(:hover,:focus-visible):enabled { background:var(--dropdown-hover-background,#818ca626); }
  .fc-markdown-context button:disabled { opacity:.45; cursor:default; }
  .fc-markdown-context .fc-editor-icon { flex:none; }
`;

export const MarkdownOfficeView = ({
  name,
  value,
  dark,
  toggleTheme,
  actions,
  onChange,
  onSave,
  registerDraft,
  onFocus,
  onActivity,
  onError,
}: {
  name: string;
  value: string;
  dark: boolean;
  toggleTheme: () => void;
  actions: ReactNode;
  onChange: (value: string) => void;
  onSave: (value: string) => void;
  registerDraft: (read?: () => string | undefined) => void;
  onFocus: () => void;
  onActivity: () => void;
  onError: (error: Error) => void;
}) => {
  const { langCode } = useI18n();
  const frame = useRef<HTMLIFrameElement>(null);
  const editor = useRef<Vditor | undefined>(undefined);
  const callbacks = useRef({
    value,
    dark,
    toggleTheme,
    onChange,
    onSave,
    onFocus,
    onActivity,
    onError,
  });
  callbacks.current = {
    value,
    dark,
    toggleTheme,
    onChange,
    onSave,
    onFocus,
    onActivity,
    onError,
  };
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");

  const [find, setFind] = useState<"find" | "replace" | undefined>();

  useEffect(() => {
    const doc = frame.current?.contentDocument;
    const win = frame.current?.contentWindow as
      | (Window & { Vditor?: typeof Vditor })
      | null;
    if (!doc || !win) {
      return;
    }
    setState("loading");
    let active = true;
    const abort = new AbortController();
    const options = { signal: abort.signal, capture: true };
    const fail = () => {
      if (active) {
        active = false;
        setState("error");
        callbacks.current.onError(
          new Error(t("fcboard.could_not_capture_document")),
        );
      }
    };
    const timer = window.setTimeout(fail, 15000);
    const base = new URL(
      `${import.meta.env.BASE_URL}${
        import.meta.env.DEV ? "node_modules/" : ""
      }vditor`,
      window.location.origin,
    ).href;
    const policy = doc.createElement("meta");
    policy.httpEquiv = "Content-Security-Policy";
    policy.content =
      "default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; base-uri 'none'; form-action 'none'";
    const style = doc.createElement("link");
    style.rel = "stylesheet";
    style.href = `${base}/dist/index.css`;
    const localStyle = doc.createElement("style");
    localStyle.textContent = layout;
    const root = doc.createElement("div");
    root.id = "editor";
    const script = doc.createElement("script");
    script.src = `${base}/dist/index.min.js`;
    script.onerror = fail;
    script.onload = () => {
      if (!active) {
        return;
      }
      if (!win.Vditor) {
        fail();
        return;
      }
      let instance: Vditor;
      try {
        instance = new win.Vditor(root, {
          cdn: base,
          value: callbacks.current.value,
          mode: "wysiwyg",
          height: "100%",
          lang:
            langCode === "zh-TW"
              ? "zh_TW"
              : langCode.startsWith("zh")
              ? "zh_CN"
              : "en_US",
          outline: { enable: true, position: "left" },
          cache: { enable: false },
          theme: callbacks.current.dark ? "dark" : "classic",
          preview: {
            markdown: { sanitize: true },
            math: { engine: "KaTeX" },
            theme: { current: callbacks.current.dark ? "dark" : "light" },
          },
          upload: {
            accept: MARKDOWN_IMAGE_TYPES.join(","),
            max: MAX_MARKDOWN_IMAGE_BYTES,
            handler: (files) => {
              if (
                files.some(
                  (file) => !file || !MARKDOWN_IMAGE_TYPES.includes(file.type),
                )
              ) {
                return t("fcboard.markdown_insert_image_error");
              }
              if (
                files.reduce((size, file) => size + file.size, 0) >
                MAX_MARKDOWN_IMAGE_BYTES
              ) {
                return t("errors.fileTooBig", { maxSize: "8 MB" });
              }
              return Promise.all(
                files.map(async (file) => {
                  const address = await getDataURL(file);
                  const name = file.name.replace(/[[\]\\\r\n]/g, " ");
                  return `![${name}](${address})`;
                }),
              )
                .then((images) => {
                  if (active && images.length) {
                    instance.insertMD(images.join("\n\n"));
                    callbacks.current.onChange(instance.getValue());
                    callbacks.current.onActivity();
                  }
                  return null;
                })
                .catch(() => {
                  if (active) {
                    callbacks.current.onError(
                      new Error(t("fcboard.markdown_insert_image_error")),
                    );
                  }
                  return null;
                });
            },
          },
          toolbar: [
            ...["outline", "headings", "bold", "italic", "strike", "link"].map(
              glyphItem,
            ),
            "|",
            {
              name: "office-save",
              tip: t("buttons.save"),
              icon: editorGlyph("save"),
              click: () => callbacks.current.onSave(instance.getValue()),
            },
            glyphItem("upload"),
            "|",
            glyphItem("content-theme"),
            {
              name: "office-theme",
              tip: t(
                callbacks.current.dark
                  ? "buttons.lightMode"
                  : "buttons.darkMode",
              ),
              icon: toolbarGlyph(callbacks.current.dark ? bulb : moon),
              click: () => callbacks.current.toggleTheme(),
            },
            "|",
            ...["list", "ordered-list", "check", "table"].map(glyphItem),
            "|",
            ...["quote", "code", "inline-code"].map(glyphItem),
            "line",
            "|",
            glyphItem("undo"),
            glyphItem("redo"),
            "|",
            {
              name: "office-find",
              tip: t("fcboard.office_find_replace"),
              icon: toolbarGlyph(search),
              click: () => setFind((open) => (open ? undefined : "find")),
            },
            {
              name: "more",
              tip: t("fcboard.settings"),
              icon: editorGlyph("editor-panel"),
              toolbar: [
                "edit-mode",
                "both",
                "preview",
                glyphItem("code-theme"),
              ],
            },
          ],
          input: (content) => {
            if (active) {
              callbacks.current.onChange(content);
              callbacks.current.onActivity();
            }
          },
          after: () => {
            if (active) {
              window.clearTimeout(timer);
              editor.current = instance;
              mountMarkdownContextMenu(
                root,
                instance,
                editorGlyph,
                pasteContent,
                (error) => callbacks.current.onError(error),
                abort.signal,
              );
              const original = instance.getValue();
              registerDraft(() => {
                const edited = instance.getValue();
                return edited === original ? undefined : edited;
              });
              instance.setTheme(
                callbacks.current.dark ? "dark" : "classic",
                callbacks.current.dark ? "dark" : "light",
              );
              setState("ready");
              callbacks.current.onActivity();
            }
          },
        });
      } catch {
        fail();
      }
    };
    doc.addEventListener(
      "pointerdown",
      () => callbacks.current.onFocus(),
      options,
    );
    doc.addEventListener(
      "scroll",
      () => callbacks.current.onActivity(),
      options,
    );
    doc.addEventListener(
      "keydown",
      (event) => {
        if (!(event.ctrlKey || event.metaKey) || !editor.current) {
          return;
        }
        const key = event.key.toLowerCase();
        if (key === "f" || key === "h" || key === "s") {
          event.preventDefault();
          event.stopPropagation();
          if (key === "s") {
            callbacks.current.onSave(editor.current.getValue());
          } else {
            setFind(key === "h" ? "replace" : "find");
          }
        }
      },
      options,
    );
    doc.head.replaceChildren(policy, style, localStyle, script);
    doc.body.replaceChildren(root);
    return () => {
      active = false;
      window.clearTimeout(timer);
      abort.abort();
      registerDraft();
      editor.current?.destroy();
      editor.current = undefined;
    };
  }, [langCode, registerDraft]);

  useEffect(() => {
    editor.current?.setTheme(
      dark ? "dark" : "classic",
      dark ? "dark" : "light",
    );
    const control = frame.current?.contentDocument?.querySelector(
      '[data-type="office-theme"]',
    );
    if (control) {
      control.setAttribute(
        "aria-label",
        t(dark ? "buttons.lightMode" : "buttons.darkMode"),
      );
      control.setAttribute("aria-pressed", String(dark));
      control.innerHTML = toolbarGlyph(dark ? bulb : moon);
    }
  }, [dark]);

  return (
    <div className="fc-markdown-office">
      {state === "loading" && (
        <div role="status">{t("fcboard.processing")}</div>
      )}
      {state === "error" && (
        <div role="alert">{t("fcboard.could_not_capture_document")}</div>
      )}
      <iframe
        ref={frame}
        title={name}
        sandbox="allow-same-origin allow-scripts"
      />
      {find && frame.current && state === "ready" && (
        <MarkdownFind
          frame={frame.current}
          replaceOpen={find === "replace"}
          toggleReplace={() => setFind(find === "replace" ? "find" : "replace")}
          close={() => {
            setFind(undefined);
            editor.current?.focus();
          }}
          commit={() => {
            if (editor.current) {
              const content = editor.current.getValue();
              editor.current.setValue(content);
              callbacks.current.onChange(content);
              callbacks.current.onActivity();
            }
          }}
        />
      )}
      {actions}
    </div>
  );
};
