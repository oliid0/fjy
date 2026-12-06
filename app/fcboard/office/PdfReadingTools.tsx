import { useEffect, useRef, useState } from "react";
import { t } from "@fcboard/fcboard/i18n";

import type { DocumentReader } from "../documentReader";
import type { PdfScroll, PdfSpread } from "../pdfLayout";

const icons = import.meta.glob<string>("./office-icons/pdf/*.svg", {
  eager: true,
  import: "default",
  query: "?url",
});

const PdfMenuIcon = ({ name }: { name: string }) => {
  const icon = `url("${icons[`./office-icons/pdf/${name}.svg`]}")`;
  return (
    <span
      className="fc-office-control-icon"
      aria-hidden="true"
      style={{ maskImage: icon, WebkitMaskImage: icon }}
    />
  );
};

export const PdfText = ({
  reader,
  page,
  width,
}: {
  reader: DocumentReader;
  page: number;
  width: number;
}) => {
  const layer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = layer.current;
    if (!container || !reader.textLayer) {
      return;
    }
    const request = new AbortController();
    void reader
      .textLayer(page, width, container, request.signal)
      .catch(() => {});
    return () => {
      request.abort();
      container.replaceChildren();
    };
  }, [reader, page, width]);
  return <div ref={layer} className="fc-pdf-text-layer" />;
};

export function PdfReadingTools(props: {
  page: number;
  pages: number;
  name: string;
  bytes: number;
  disabled: boolean;
  go: (page: number) => void;
  rotate: (direction: number) => void;
  scroll: PdfScroll;
  setScroll: (mode: PdfScroll) => void;
  spread: PdfSpread;
  setSpread: (mode: PdfSpread) => void;
  hand: boolean;
  setHand: (hand: boolean) => void;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const [properties, setProperties] = useState(false);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (menu.current && !menu.current.contains(event.target as Node)) {
        menu.current.open = false;
      }
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, []);
  const choice = (
    icon: string,
    label: string,
    run: () => void,
    checked?: boolean,
    disabled = false,
  ) => (
    <button
      type="button"
      key={label}
      role={checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => {
        if (menu.current) {
          menu.current.open = false;
        }
        run();
      }}
    >
      <PdfMenuIcon name={icon} />
      {label}
    </button>
  );
  return (
    <>
      <details
        ref={menu}
        className="fc-pdf-more"
        onToggle={(event) => {
          const details = event.currentTarget;
          const host = details.closest<HTMLElement>(".fc-document-window-view");
          const trigger = details.querySelector("summary");
          if (!details.open || !host || !trigger) {
            return;
          }
          const bounds = host.getBoundingClientRect();
          const scale = bounds.height / host.offsetHeight || 1;
          const top =
            (trigger.getBoundingClientRect().bottom - bounds.top) / scale;
          details.style.setProperty(
            "--fc-pdf-reading-menu-top",
            `${top + 4}px`,
          );
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && menu.current) {
            menu.current.open = false;
            menu.current.querySelector("summary")?.focus();
            event.stopPropagation();
          }
        }}
      >
        <summary
          aria-label={t("labels.more_options")}
          title={t("labels.more_options")}
        >
          <PdfMenuIcon name="menuToggle" />
        </summary>
        <div role="menu" className="fc-pdf-zoom-menu">
          {choice(
            "firstPage",
            t("fcboard.pdf_first"),
            () => props.go(0),
            undefined,
            props.disabled || props.page === 0,
          )}
          {choice(
            "lastPage",
            t("fcboard.pdf_last"),
            () => props.go(props.pages - 1),
            undefined,
            props.disabled || props.page === props.pages - 1,
          )}
          <div role="separator" />
          {choice("rotateCw", t("fcboard.pdf_rotate_right"), () =>
            props.rotate(90),
          )}
          {choice("rotateCcw", t("fcboard.pdf_rotate_left"), () =>
            props.rotate(-90),
          )}
          <div role="separator" />
          {choice(
            "selectTool",
            t("fcboard.pdf_text"),
            () => props.setHand(false),
            !props.hand,
          )}
          {choice(
            "handTool",
            t("fcboard.pdf_hand"),
            () => props.setHand(true),
            props.hand,
          )}
          <div role="separator" />
          {(["vertical", "horizontal", "wrapped"] as const).map((mode) =>
            choice(
              `scroll${mode[0].toUpperCase()}${mode.slice(1)}`,
              t(`fcboard.pdf_${mode}`),
              () => props.setScroll(mode),
              props.scroll === mode,
            ),
          )}
          <div role="separator" />
          {(["none", "odd", "even"] as const).map((mode) =>
            choice(
              `spread${mode[0].toUpperCase()}${mode.slice(1)}`,
              t(`fcboard.pdf_${mode}`),
              () => props.setSpread(mode),
              props.spread === mode,
            ),
          )}
          <div role="separator" />
          {choice("documentProperties", t("fcboard.pdf_properties"), () =>
            setProperties(true),
          )}
        </div>
      </details>
      {properties && (
        <section
          className="fc-pdf-properties"
          role="dialog"
          aria-label={t("fcboard.pdf_properties")}
        >
          <strong>{props.name}</strong>
          <p>
            {t("fcboard.pdf_details", {
              pages: props.pages,
              bytes: props.bytes.toLocaleString(),
            })}
          </p>
          <button type="button" onClick={() => setProperties(false)}>
            {t("buttons.close")}
          </button>
        </section>
      )}
    </>
  );
}
