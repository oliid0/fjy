import { useEffect, useState } from "react";
import { t } from "@fcboard/fcboard/i18n";

import { MaterialPanel } from "./MaterialPanel";

export const SummaryText = ({
  value,
  placeholder,
}: {
  value: string;
  placeholder: string;
}) => {
  const [expanded, setExpanded] = useState(false);
  const [rendered, setRendered] = useState<{ source: string; html: string }>();
  useEffect(() => {
    if (!value) {
      return;
    }
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const { default: markdown } = await import("vditor/dist/method");
        const cdn = new URL(
          `${import.meta.env.BASE_URL}${
            import.meta.env.DEV ? "node_modules/" : ""
          }vditor`,
          location.origin,
        ).href;
        const html = await markdown.md2html(value, {
          cdn,
          mode: "light",
          markdown: { sanitize: true },
        });
        if (active) {
          setRendered({ source: value, html });
        }
      } catch {
        // The transcript remains readable when local preview assets are unavailable.
      }
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [value]);
  const content =
    rendered?.source === value ? (
      <article
        className="fc-summary-markdown"
        dangerouslySetInnerHTML={{ __html: rendered.html }}
      />
    ) : (
      <article className="fc-summary-plain">{value || placeholder}</article>
    );
  return (
    <>
      {content}
      <button
        type="button"
        className="fc-summary-text"
        aria-label={t("fcboard.view_summary_full_screen")}
        disabled={!value}
        onClick={() => setExpanded(true)}
      >
        {t("fcboard.view_summary_full_screen")}
      </button>
      {expanded && (
        <MaterialPanel
          centered
          className="fc-summary-fullscreen"
          role="dialog"
          aria-label={t("fcboard.ai_summary")}
          onDismiss={() => setExpanded(false)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              setExpanded(false);
            }
          }}
        >
          {content}
          <button
            type="button"
            className="fc-summary-text"
            aria-label={t("fcboard.exit_full_screen_summary")}
            onClick={() => setExpanded(false)}
          >
            {t("fcboard.exit_full_screen_summary")}
          </button>
        </MaterialPanel>
      )}
    </>
  );
};
