import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useFcboardAPI } from "@fcboard/fcboard";
import { ResourceWindow } from "@fcboard/fcboard/components/ResourceWindow";
import { t } from "@fcboard/fcboard/i18n";

import type { InteractiveResourceFrameProps } from "@fcboard/fcboard/components/InteractiveResourceFrame";

import { classroomCommands } from "./commands";
import { OfficeWindowHeader } from "./office/OfficeWindowHeader";

import {
  documentSource,
  documentWindowReady,
  focusDocument,
  focusedDocument,
  releaseDocumentSource,
  watchDocumentFocus,
} from "./documentWindows";

import type { DocumentInput } from "./documentInput";
import type { ReactNode } from "react";

const FilePreview = lazy(() =>
  import("./FilePreview").then((module) => ({ default: module.FilePreview })),
);

export const DocumentObject = ({
  resource,
  objectId,
  window,
}: InteractiveResourceFrameProps) => {
  const api = useFcboardAPI();
  const active = useSyncExternalStore(watchDocumentFocus, focusedDocument);
  const [source, setSource] = useState<{
    key: string;
    file?: DocumentInput;
    error?: string;
  }>();
  const key = resource.document!.key;
  const file = source?.key === key ? source.file : undefined;
  const error = source?.key === key ? source.error : undefined;
  const root = useRef<HTMLDivElement>(null);
  const closeRequest = useRef<(() => void) | undefined>(undefined);
  const windowRef = useRef(window);
  windowRef.current = window;
  const close = useCallback(
    (advance = true, signal?: AbortSignal) => {
      if (focusedDocument() === objectId) {
        focusDocument();
      }
      documentWindowReady(key, t("fcboard.no_document_is_open"));
      releaseDocumentSource(key);
      windowRef.current?.onClose();
      if (classroomCommands.has("document.window.closed")) {
        void classroomCommands
          .execute({
            name: "document.window.closed",
            args: { id: objectId, advance, signal },
          })
          .catch(() => {});
      }
    },
    [key, objectId],
  );
  const report = useCallback(
    (failure?: string) => documentWindowReady(key, failure),
    [key],
  );
  useEffect(() => {
    let mounted = true;
    void documentSource(key)
      .then((source) => {
        if (!source) {
          throw new Error(t("fcboard.no_document_is_open"));
        }
        if (mounted) {
          setSource({ key, file: source });
        }
      })
      .catch((failure: unknown) => {
        const message =
          failure instanceof Error ? failure.message : String(failure);
        if (mounted) {
          setSource({ key, error: message });
          documentWindowReady(key, message);
        }
      });
    return () => {
      mounted = false;
    };
  }, [key]);
  useEffect(() => {
    const node = root.current;
    return () => {
      queueMicrotask(() => {
        if (node && !node.isConnected && focusedDocument() === objectId) {
          focusDocument();
        }
      });
    };
  }, [objectId]);
  if (!api || !window) {
    return null;
  }
  const pending = (drag: ReactNode, error?: string) => (
    <section className="fc-document-window-view">
      <OfficeWindowHeader
        name={resource.title}
        close={() => close()}
        drag={drag}
      />
      {error && (
        <div className="fc-document-object-status" role="alert">
          {error}
        </div>
      )}
    </section>
  );
  return (
    <div
      ref={root}
      className="fc-document-object"
      onPointerDownCapture={() => focusDocument(objectId)}
      onFocus={() => focusDocument(objectId)}
    >
      <ResourceWindow
        {...window}
        title={resource.title}
        onClose={() => (closeRequest.current ?? close)()}
      >
        {(drag) =>
          error ? (
            pending(drag, error)
          ) : file ? (
            <Suspense fallback={pending(drag)}>
              <FilePreview
                key={key}
                api={api}
                file={file}
                objectId={objectId}
                active={active === objectId}
                dragHandle={drag}
                closeRequest={closeRequest}
                onReady={report}
                onClose={close}
              />
            </Suspense>
          ) : (
            pending(drag)
          )
        }
      </ResourceWindow>
    </div>
  );
};
