import { useEffect, useRef, useState } from "react";
import { t } from "@fcboard/fcboard/i18n";

import { OfficeControlIcon } from "./OfficeControlIcon";

import type { DocumentReader } from "./documentReader";
import type { PdfScroll, PdfSpread } from "./pdfLayout";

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
  open: () => void;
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
      {label}
    </button>
  );
  return (
    <>
      <details
        ref={menu}
        className="fc-pdf-more"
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
          <OfficeControlIcon name="more" />
        </summary>
        <div role="menu" className="fc-pdf-zoom-menu">
          {choice(t("buttons.load"), props.open)}
          {choice(
            t("fcboard.pdf_first"),
            () => props.go(0),
            undefined,
            props.disabled || props.page === 0,
          )}
          {choice(
            t("fcboard.pdf_last"),
            () => props.go(props.pages - 1),
            undefined,
            props.disabled || props.page === props.pages - 1,
          )}
          {choice(t("fcboard.pdf_rotate_right"), () => props.rotate(90))}
          {choice(t("fcboard.pdf_rotate_left"), () => props.rotate(-90))}
          {choice(
            t("fcboard.pdf_text"),
            () => props.setHand(false),
            !props.hand,
          )}
          {choice(t("fcboard.pdf_hand"), () => props.setHand(true), props.hand)}
          {(["vertical", "horizontal", "wrapped"] as const).map((mode) =>
            choice(
              t(`fcboard.pdf_${mode}`),
              () => props.setScroll(mode),
              props.scroll === mode,
            ),
          )}
          {(["none", "odd", "even"] as const).map((mode) =>
            choice(
              t(`fcboard.pdf_${mode}`),
              () => props.setSpread(mode),
              props.spread === mode,
            ),
          )}
          {choice(t("fcboard.pdf_properties"), () => setProperties(true))}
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
