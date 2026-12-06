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
        const [{ marked }, { default: DOMPurify }] = await Promise.all([
          import("marked"),
          import("dompurify"),
        ]);
        const html = DOMPurify.sanitize(marked.parse(value, { async: false }));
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
