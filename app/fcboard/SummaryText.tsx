import { useEffect, useState } from "react";

export const SummaryText = ({
  value,
  placeholder,
  streaming = false,
}: {
  value: string;
  placeholder: string;
  streaming?: boolean;
}) => {
  const [rendered, setRendered] = useState<{ source: string; html: string }>();
  useEffect(() => {
    if (!value || streaming) {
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
  }, [value, streaming]);
  return rendered?.source === value ? (
    <article
      className="fc-summary-markdown"
      dangerouslySetInnerHTML={{ __html: rendered.html }}
    />
  ) : (
    <article className="fc-summary-plain">{value || placeholder}</article>
  );
};
