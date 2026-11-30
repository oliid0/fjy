import { t } from "@fcboard/fcboard/i18n";

import type Vditor from "vditor";

const clipboardContent = (doc: Document, html: string) => {
  const body = doc.createElement("template");
  body.innerHTML = html;
  body.content
    .querySelectorAll("script,style,.vditor-ir__marker,.vditor-ir__preview")
    .forEach((node) => node.remove());
  body.content.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
  body.content
    .querySelectorAll("p,div,h1,h2,h3,h4,h5,h6,li,tr,pre,blockquote")
    .forEach((node) => node.append("\n"));
  return (body.content.textContent || "")
    .replace(/\u00a0/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};

export const mountMarkdownContextMenu = (
  root: HTMLElement,
  editor: Vditor,
  glyph: (name: string) => string,
  pasteContent: () => Promise<DataTransfer>,
  onError: (error: Error) => void,
  signal: AbortSignal,
) => {
  const doc = root.ownerDocument;
  const win = doc.defaultView!;
  const menu = doc.createElement("div");
  menu.className = "fc-markdown-context";
  menu.setAttribute("role", "menu");
  menu.hidden = true;

  let range: Range | undefined;
  let editable: HTMLElement | null;
  let revision = 0;
  const restore = () => {
    if (!editable?.isConnected) {
      return false;
    }
    editable.focus({ preventScroll: true });
    if (range && editable.contains(range.commonAncestorContainer)) {
      doc.getSelection()?.removeAllRanges();
      doc.getSelection()?.addRange(range);
    }
    return true;
  };

  const copy = async (mode: "selection" | "html" | "plain") => {
    if (mode === "selection" && doc.execCommand("copy")) {
      return;
    }
    const selected = doc.createElement("div");
    if (range && !range.collapsed) {
      selected.append(range.cloneContents());
    }
    const html = selected.innerHTML || editor.getHTML();
    const plain = mode === "html" ? html : clipboardContent(doc, html);
    const styled = mode === "plain" ? undefined : html;
    const setContents = (event: ClipboardEvent) => {
      if (event.clipboardData) {
        event.preventDefault();
        event.stopImmediatePropagation();
        event.clipboardData.setData("text/plain", plain);
        if (styled) {
          event.clipboardData.setData("text/html", styled);
        }
      }
    };
    doc.addEventListener("copy", setContents, true);
    try {
      if (doc.execCommand("copy")) {
        return;
      }
    } finally {
      doc.removeEventListener("copy", setContents, true);
    }
    if (styled && win.navigator.clipboard?.write && globalThis.ClipboardItem) {
      await win.navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([styled], { type: "text/html" }),
          "text/plain": new Blob([plain], { type: "text/plain" }),
        }),
      ]);
    } else {
      await win.navigator.clipboard.writeText(plain);
    }
  };

  const actions = [
    { label: t("labels.copy"), icon: "copy", run: () => copy("selection") },
    {
      label: t("fcboard.markdown_copy_html"),
      icon: "code",
      run: () => copy("html"),
    },
    {
      label: t("fcboard.markdown_copy_plain"),
      icon: "symbol-string",
      run: () => copy("plain"),
    },
    {
      label: t("labels.paste"),
      icon: "clippy",
      run: async () => {
        const current = revision;
        const contents = await pasteContent();
        if (
          !signal.aborted &&
          current === revision &&
          contents.types.length &&
          restore()
        ) {
          editable?.dispatchEvent(
            new ClipboardEvent("paste", {
              bubbles: true,
              cancelable: true,
              clipboardData: contents,
            }),
          );
        }
      },
      error: t("errors.asyncPasteFailedOnRead"),
    },
    {
      label: t("fcboard.markdown_insert_image"),
      icon: "upload",
      run: () =>
        root
          .querySelector<HTMLInputElement>(
            '[data-type="upload"] input[type="file"]',
          )
          ?.click(),
      error: t("fcboard.markdown_insert_image_error"),
    },
  ];
  const buttons = actions.map(({ label, icon, run, error }) => {
    const button = doc.createElement("button");
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.innerHTML = glyph(icon);
    button.append(label);
    button.onclick = () => {
      menu.hidden = true;
      restore();
      void Promise.resolve()
        .then(run)
        .catch(() => {
          if (!signal.aborted) {
            onError(
              new Error(error ?? t("errors.copyToSystemClipboardFailed")),
            );
          }
        });
    };
    menu.append(button);
    return button;
  });
  root.append(menu);

  doc.addEventListener(
    "pointerdown",
    (event) => {
      if (!event.composedPath().includes(menu)) {
        revision++;
        menu.hidden = true;
      }
    },
    { capture: true, signal },
  );
  root.addEventListener(
    "contextmenu",
    (event) => {
      const host = (event.target as Element).closest<HTMLElement>(
        ".vditor-reset",
      );
      if (!host) {
        return;
      }
      event.preventDefault();
      revision++;
      editable = host.closest('[contenteditable="true"]');
      const selection = doc.getSelection();
      range =
        selection?.rangeCount &&
        host.contains(selection.getRangeAt(0).commonAncestorContainer)
          ? selection.getRangeAt(0).cloneRange()
          : undefined;
      buttons[0].disabled = !range || range.collapsed;
      buttons[3].disabled = buttons[4].disabled = !editable;
      menu.hidden = false;
      menu.style.left = `${Math.max(
        4,
        Math.min(event.clientX, win.innerWidth - menu.offsetWidth - 4),
      )}px`;
      menu.style.top = `${Math.max(
        4,
        Math.min(event.clientY, win.innerHeight - menu.offsetHeight - 4),
      )}px`;
      buttons
        .find((button) => !button.disabled)
        ?.focus({ preventScroll: true });
    },
    { signal },
  );
  doc.addEventListener(
    "keydown",
    (event) => {
      if (menu.hidden) {
        revision++;
      } else if (event.key === "Escape") {
        event.preventDefault();
        menu.hidden = true;
        restore();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const enabled = buttons.filter((button) => !button.disabled);
        const offset = event.key === "ArrowDown" ? 1 : -1;
        const focused = enabled.findIndex(
          (button) => button === doc.activeElement,
        );
        enabled[(focused + offset + enabled.length) % enabled.length]?.focus();
      }
    },
    { signal },
  );
};
