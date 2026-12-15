import { t } from "@fcboard/fcboard/i18n";
import DOMPurify from "dompurify";
import { memo, useEffect, useRef, useState } from "react";

import type { GeneratedResource } from "./generatedResources";

export type GenerationJob = {
  controller: AbortController;
  id: string;
  prompt: string;
  error?: string;
};

// Static image documents cannot run the lesson or call the board. Never mount
// a live simulation for every item in a scrolling gallery.
const previewImage = (item: GeneratedResource) => {
  const content = DOMPurify.sanitize(item.html, {
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: [
      "iframe",
      "object",
      "embed",
      "audio",
      "video",
      "link",
      "base",
      "meta",
    ],
  });
  const serializer = new XMLSerializer();
  const chart =
    content.querySelector("#fc-vega > svg") ??
    content.querySelector("svg[viewBox]");
  if (chart) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
      serializer.serializeToString(chart),
    )}`;
  }
  const page = document.createElement("div");
  page.style.cssText =
    "width:800px;height:450px;overflow:hidden;background:white;font:24px sans-serif";
  page.append(content);
  if (
    !page.querySelector("img,svg") &&
    !Array.from(page.childNodes).some(
      (node) => node.nodeName !== "STYLE" && node.textContent?.trim(),
    )
  ) {
    page.textContent = item.title;
  }
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><foreignObject width="800" height="450">${serializer.serializeToString(
      page,
    )}</foreignObject></svg>`,
  )}`;
};

const Preview = memo(({ item }: { item: GeneratedResource }) => {
  const root = useRef<HTMLDivElement>(null);
  const [source, setSource] = useState("");
  useEffect(() => {
    if (!root.current || typeof IntersectionObserver === "undefined") {
      setSource(previewImage(item));
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setSource(previewImage(item));
          observer.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(root.current);
    return () => observer.disconnect();
  }, [item]);
  return (
    <div ref={root} className="fc-resource-icon">
      {source && <img src={source} alt="" draggable={false} />}
    </div>
  );
});
Preview.displayName = "GeneratedResourcePreview";

export const GeneratedGallery = ({
  items,
  jobs,
  busy,
  open,
  remove,
  dismiss,
  retry,
}: {
  items: GeneratedResource[];
  jobs: GenerationJob[];
  busy: boolean;
  open: (id: string) => void;
  remove: (ids: ReadonlySet<string>) => Promise<boolean>;
  dismiss: (job: GenerationJob) => void;
  retry: (job: GenerationJob) => void;
}) => {
  const [selected, setSelected] = useState(new Set<string>());
  const [deleting, setDeleting] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const origin = useRef({ x: 0, y: 0 });
  const suppress = useRef("");
  const stop = () => clearTimeout(timer.current);
  useEffect(() => stop, []);
  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  const select = (id: string) => {
    stop();
    if (suppress.current !== id) {
      suppress.current = id;
      toggle(id);
    }
  };
  return (
    <section aria-label={t("fcboard.my_resources")}>
      <div className="fc-resource-grid fc-generated-grid">
        {jobs.map((job) => (
          <div key={job.id} className="fc-generation-job">
            <span>{job.prompt}</span>
            {job.error ? (
              <>
                <small role="alert">{job.error}</small>
                <button onClick={() => retry(job)}>{t("chat.retry")}</button>
              </>
            ) : (
              <small role="status">
                {t("fcboard.generating_teaching_resource")}
              </small>
            )}
            <button onClick={() => dismiss(job)}>{t("buttons.cancel")}</button>
          </div>
        ))}
        {items.map((item) => (
          <button
            key={item.id}
            disabled={busy || deleting}
            aria-pressed={selected.has(item.id)}
            onPointerDown={(event) => {
              stop();
              suppress.current = "";
              if (event.button !== 0) {
                return;
              }
              origin.current = { x: event.clientX, y: event.clientY };
              timer.current = setTimeout(() => select(item.id), 450);
            }}
            onPointerMove={(event) => {
              if (
                Math.hypot(
                  event.clientX - origin.current.x,
                  event.clientY - origin.current.y,
                ) > 10
              ) {
                stop();
              }
            }}
            onPointerUp={stop}
            onPointerLeave={stop}
            onPointerCancel={stop}
            onContextMenu={(event) => {
              event.preventDefault();
              select(item.id);
            }}
            onClick={(event) => {
              stop();
              if (suppress.current === item.id && event.detail !== 0) {
                suppress.current = "";
                return;
              }
              if (selected.size) {
                toggle(item.id);
              } else {
                open(item.id);
              }
            }}
          >
            <Preview item={item} />
            <span>{item.title}</span>
          </button>
        ))}
      </div>
      {!!selected.size && (
        <div className="fc-generation-actions">
          <button disabled={deleting} onClick={() => setSelected(new Set())}>
            {t("buttons.cancel")}
          </button>
          <button
            disabled={deleting || busy}
            onClick={() => {
              setDeleting(true);
              void remove(selected)
                .then((deleted) => {
                  if (deleted) {
                    setSelected(new Set());
                  }
                })
                .finally(() => setDeleting(false));
            }}
          >
            {t("labels.delete")} ({selected.size})
          </button>
        </div>
      )}
    </section>
  );
};
