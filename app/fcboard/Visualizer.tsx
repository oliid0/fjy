import { useEffect, useRef, useState } from "react";
import { t } from "@fcboard/fcboard/i18n";
import { ResourceWindow } from "@fcboard/fcboard/components/ResourceWindow";
import {
  CloseIcon,
  fullscreenIcon,
  ImageIcon,
} from "@fcboard/fcboard/components/icons";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { contentViewport } from "./board";
import { savePageFiles } from "./boardFile";
import { liveVideoSourceStyle, paintLiveVideo } from "./liveVideo";
import {
  captureVisualizerPhoto,
  composeVisualizerPhotos,
  deleteVisualizerPhotos,
  readVisualizerPhotos,
  saveVisualizerPhoto,
} from "./visualizerPhotos";

import "./Visualizer.scss";

import type { ComponentProps } from "react";

import type { VisualizerPhoto } from "./visualizerPhotos";

const slots = [0, 1, 2, 3];

const Photo = ({ photo }: { photo: VisualizerPhoto }) => {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(photo.image);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [photo.image]);
  return src ? <img src={src} alt="" draggable={false} loading="lazy" /> : null;
};

const photoName = (photo: VisualizerPhoto) =>
  new Date(photo.capturedAt).toLocaleString();

export const Visualizer = ({
  api,
  title,
  frame,
}: {
  api: FcboardImperativeAPI;
  title: string;
  frame: Omit<ComponentProps<typeof ResourceWindow>, "title" | "children">;
}) => {
  const root = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const liveCanvas = useRef<HTMLCanvasElement>(null);
  const operation = useRef<AbortController | undefined>(undefined);
  const [fullscreen, setFullscreen] = useState(false);
  const [gallery, setGallery] = useState(false);
  const [preview, setPreview] = useState<VisualizerPhoto>();
  const [photos, setPhotos] = useState<VisualizerPhoto[]>();
  const [historyError, setHistoryError] = useState(false);
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [shots, setShots] = useState<VisualizerPhoto[]>([]);
  const [retake, setRetake] = useState<number>();
  const [cameraAttempt, setCameraAttempt] = useState(0);
  const [camera, setCamera] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const next = retake ?? shots.length;
  const cameraSlot = next < slots.length ? next : undefined;
  const cameraNeeded = cameraSlot !== undefined;
  const canCapture = !busy && camera === "ready" && next < slots.length;

  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    const update = () => {
      setFullscreen(document.fullscreenElement === root.current);
    };
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);

  useEffect(() => {
    let active = true;
    void readVisualizerPhotos().then(
      (items) => {
        if (active) {
          setPhotos(items);
          setHistoryError(false);
        }
      },
      () => {
        if (active) {
          setHistoryError(true);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [historyAttempt]);

  useEffect(() => {
    const element = video.current;
    const canvas = liveCanvas.current;
    if (gallery || !element || !canvas || !cameraNeeded) {
      return;
    }
    let active = true;
    let stream: MediaStream | undefined;
    let stopPainting: (() => void) | undefined;
    const stop = () => stream?.getTracks().forEach((track) => track.stop());
    const unavailable = () => {
      if (active) {
        setCamera("error");
      }
    };
    setCamera("loading");
    const start = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "user" } },
        });
        if (!active) {
          stop();
          return;
        }
        stream.getVideoTracks().forEach((track) => {
          track.addEventListener("ended", unavailable, { once: true });
        });
        element.srcObject = stream;
        stopPainting = paintLiveVideo(element, canvas, () =>
          setCamera("ready"),
        );
        await element.play();
      } catch {
        stopPainting?.();
        stop();
        unavailable();
      }
    };
    void start();
    return () => {
      active = false;
      stopPainting?.();
      stop();
      element.srcObject = null;
    };
  }, [cameraAttempt, cameraNeeded, gallery]);

  const toggleFullscreen = () => {
    if (fullscreen && document.fullscreenElement === root.current) {
      void document.exitFullscreen().catch(() => {});
    } else if (!fullscreen) {
      void root.current?.requestFullscreen?.().catch(() => {});
    }
    setFullscreen(!fullscreen);
  };

  const run = async (
    failure: string,
    action: (signal: AbortSignal) => Promise<void>,
  ) => {
    if (operation.current) {
      return;
    }
    const request = new AbortController();
    operation.current = request;
    setBusy(true);
    setError("");
    try {
      await action(request.signal);
    } catch {
      if (!request.signal.aborted) {
        setError(failure);
      }
    } finally {
      operation.current = undefined;
      if (!request.signal.aborted) {
        setBusy(false);
      }
    }
  };
  const capture = () => {
    const element = video.current;
    if (!element || !canCapture) {
      return;
    }
    void run(t("fcboard.visualizer.captureError"), async (signal) => {
      const photo = await captureVisualizerPhoto(element);
      signal.throwIfAborted();
      await saveVisualizerPhoto(photo);
      signal.throwIfAborted();
      setShots((previous) => {
        const result = previous.slice();
        result[next] = photo;
        return result;
      });
      setRetake(undefined);
      setHistoryAttempt((attempt) => attempt + 1);
    });
  };
  const insert = (items: VisualizerPhoto[], composite: boolean) =>
    void run(t("errors.imageInsertError"), async (signal) => {
      const images = composite
        ? [await composeVisualizerPhotos(items, signal)]
        : items.map((item) => item.image);
      signal.throwIfAborted();
      const view = contentViewport(api);
      const inserted = await api.insertImages(
        images.map(
          (image, index) =>
            new File(
              [image],
              `visualizer-${items[0].capturedAt}-${index + 1}.jpg`,
              {
                type: "image/jpeg",
              },
            ),
        ),
        (view.left + view.right) / 2,
        (view.top + view.bottom) / 2,
      );
      signal.throwIfAborted();
      if (!inserted.length) {
        throw new Error(t("errors.imageInsertError"));
      }
      frame.onClose();
    });
  const save = (items: VisualizerPhoto[]) =>
    void run(t("fcboard.visualizer.saveError"), async (signal) => {
      await savePageFiles(
        items.map((photo, index) => ({ page: index + 1, blob: photo.image })),
        `visualizer-${items[0].capturedAt}`,
        "jpg",
        signal,
      );
    });
  const remove = (items: VisualizerPhoto[]) =>
    void run(t("fcboard.visualizer.deleteError"), async (signal) => {
      const ids = new Set(items.map(({ id }) => id));
      await deleteVisualizerPhotos([...ids]);
      signal.throwIfAborted();
      setPhotos((current) => current?.filter(({ id }) => !ids.has(id)));
      setSelected((current) => current.filter((id) => !ids.has(id)));
      if (preview && ids.has(preview.id)) {
        setPreview(undefined);
      }
    });

  const back = () => {
    setError("");
    if (preview) {
      setPreview(undefined);
    } else {
      setCamera("loading");
      setGallery(false);
    }
  };
  const items = preview
    ? [preview]
    : photos?.filter(({ id }) => selected.includes(id)) ?? [];
  const fullscreenLabel = t(
    fullscreen ? "fcboard.media_exit_fullscreen" : "fcboard.fullscreen",
  );
  return (
    <div
      ref={root}
      className="fc-visualizer"
      data-fullscreen={fullscreen || undefined}
      role="dialog"
      aria-label={title}
      onKeyDownCapture={(event) => {
        if (event.key === "Escape" && fullscreen) {
          event.stopPropagation();
          toggleFullscreen();
        }
      }}
    >
      <ResourceWindow
        {...frame}
        title={title}
        minimumSize={{ width: 300, height: 240 }}
        dragToClose
        dragIcon={CloseIcon}
      >
        {(drag) => (
          <div className="fc-visualizer-body">
            <header className="fc-visualizer-header">
              {gallery && (
                <button type="button" disabled={busy} onClick={back}>
                  {t("fcboard.back")}
                </button>
              )}
              <strong>
                {gallery ? t("fcboard.visualizer.gallery") : title}
              </strong>
              <button
                type="button"
                title={fullscreenLabel}
                aria-label={fullscreenLabel}
                aria-pressed={fullscreen}
                onClick={toggleFullscreen}
              >
                {fullscreenIcon}
              </button>
              {fullscreen ? (
                <button
                  type="button"
                  aria-label={t("buttons.close")}
                  onClick={frame.onClose}
                >
                  {CloseIcon}
                </button>
              ) : (
                drag
              )}
            </header>
            {error && (
              <div className="fc-visualizer-error" role="alert">
                {error}
              </div>
            )}
            {gallery ? (
              <>
                {preview ? (
                  <div className="fc-visualizer-preview">
                    <Photo key={preview.id} photo={preview} />
                  </div>
                ) : (
                  <div className="fc-visualizer-gallery">
                    {historyError ? (
                      <div className="fc-visualizer-message" role="alert">
                        {t("fcboard.visualizer.historyError")}
                        <button
                          type="button"
                          onClick={() =>
                            setHistoryAttempt((attempt) => attempt + 1)
                          }
                        >
                          {t("fcboard.visualizer.retry")}
                        </button>
                      </div>
                    ) : !photos?.length ? (
                      <div className="fc-visualizer-message" role="status">
                        {t(
                          photos
                            ? "fcboard.visualizer.empty"
                            : "fcboard.processing",
                        )}
                      </div>
                    ) : (
                      photos.map((photo) => (
                        <div className="fc-visualizer-photo" key={photo.id}>
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={t("fcboard.preview_name", {
                              name: photoName(photo),
                            })}
                            onClick={() => {
                              setError("");
                              setPreview(photo);
                            }}
                          >
                            <Photo photo={photo} />
                          </button>
                          <input
                            type="checkbox"
                            aria-label={t("fcboard.visualizer.select", {
                              name: photoName(photo),
                            })}
                            disabled={busy}
                            checked={selected.includes(photo.id)}
                            onChange={(event) => {
                              const { checked } = event.currentTarget;
                              setSelected((current) =>
                                checked
                                  ? [...current, photo.id]
                                  : current.filter((id) => id !== photo.id),
                              );
                            }}
                          />
                        </div>
                      ))
                    )}
                  </div>
                )}
                <footer className="fc-visualizer-gallery-actions">
                  <button
                    type="button"
                    disabled={busy || !items.length}
                    onClick={() => remove(items)}
                  >
                    {t("fcboard.delete")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !items.length}
                    onClick={() => save(items)}
                  >
                    {t("fcboard.save")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !items.length}
                    onClick={() => insert(items, false)}
                  >
                    {t("fcboard.insert")}
                  </button>
                </footer>
              </>
            ) : (
              <div className="fc-visualizer-capture">
                <div className="fc-visualizer-grid">
                  {slots.map((index) => {
                    const shot = shots[index];
                    return (
                      <div
                        key={index}
                        className="fc-visualizer-slot"
                        style={{
                          gridArea: `${Math.floor(index / 2) + 1} / ${
                            (index % 2) + 1
                          }`,
                        }}
                        data-active={index === next || undefined}
                      >
                        {shot && index !== next && (
                          <button
                            type="button"
                            title={t("fcboard.visualizer.retake", {
                              page: index + 1,
                            })}
                            aria-label={t("fcboard.visualizer.retake", {
                              page: index + 1,
                            })}
                            disabled={busy}
                            onClick={() => {
                              if (!cameraNeeded) {
                                setCamera("loading");
                              }
                              setRetake(index);
                            }}
                          >
                            <Photo photo={shot} />
                          </button>
                        )}
                        {!shot && index !== next && (
                          <span aria-hidden="true">{index + 1}</span>
                        )}
                      </div>
                    );
                  })}
                  <div
                    className="fc-visualizer-live"
                    hidden={cameraSlot === undefined}
                    style={{
                      gridArea: `${Math.floor(next / 2) + 1} / ${
                        (next % 2) + 1
                      }`,
                    }}
                  >
                    <video
                      ref={video}
                      muted
                      playsInline
                      autoPlay
                      style={liveVideoSourceStyle}
                      aria-hidden="true"
                    />
                    <canvas
                      ref={liveCanvas}
                      hidden={camera !== "ready"}
                      aria-hidden="true"
                    />
                    {camera !== "ready" && (
                      <div
                        className="fc-visualizer-message"
                        role={camera === "error" ? "alert" : "status"}
                      >
                        {t(
                          camera === "error"
                            ? "fcboard.visualizer.cameraError"
                            : "fcboard.processing",
                        )}
                        {camera === "error" && (
                          <button
                            type="button"
                            onClick={() =>
                              setCameraAttempt((attempt) => attempt + 1)
                            }
                          >
                            {t("fcboard.visualizer.retry")}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
                <div className="fc-visualizer-camera-actions">
                  <button
                    type="button"
                    className="fc-visualizer-gallery-trigger"
                    title={t("fcboard.visualizer.gallery")}
                    aria-label={t("fcboard.visualizer.gallery")}
                    disabled={busy}
                    onClick={() => {
                      setError("");
                      setGallery(true);
                    }}
                  >
                    {photos?.[0] ? (
                      <Photo key={photos[0].id} photo={photos[0]} />
                    ) : (
                      ImageIcon
                    )}
                  </button>
                  <button
                    type="button"
                    className="fc-visualizer-shutter"
                    title={t("fcboard.visualizer.capture")}
                    aria-label={t("fcboard.visualizer.capture")}
                    disabled={!canCapture}
                    onClick={capture}
                  />
                  <button
                    type="button"
                    disabled={busy || !shots.length}
                    onClick={() => insert(shots, true)}
                  >
                    {t("fcboard.insert")}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </ResourceWindow>
    </div>
  );
};
