import { Capacitor, registerPlugin } from "@capacitor/core";
import { useCallback, useEffect, useRef, useState } from "react";

import { FactoryIcon } from "@fcboard/fcboard/components/FactoryIcon";
import { t, useI18n } from "@fcboard/fcboard/i18n";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import type { NativeProjectionSurface } from "@fcboard/fcboard/scene/types";

import { QRCode } from "../share/QRCode";

import { classroomCommands } from "./commands";
import { MaterialPanel } from "./MaterialPanel";
import {
  closeToolWindow,
  openToolWindow,
  projectionResourceId,
  toolWindows,
  updateToolWindow,
} from "./toolWindows";
import {
  nativeProjection,
  nativeProtocols,
  watchNativeProjection,
} from "./nativeProjection";

import "./ScreenProjection.scss";

import type { NativeProtocol, NativeReceivers } from "./nativeProjection";

import type { PluginListenerHandle } from "@capacitor/core";

type ProjectionSource =
  import("@fcboard/fcboard/scene/types").SceneProjection["video"];
type Receiver = {
  session: string;
  url: string;
  address: string;
};
type LocalNetwork = {
  address: string;
  name: string;
  transport: "wifi" | "ethernet" | "";
};
type Sender = { session: string; sender: string };
type Signal = Sender &
  ({ kind: "offer" | "restart"; sdp: string } | { kind: "left" });

const projection = registerPlugin<{
  start(options: { session: string }): Promise<Receiver>;
  network(options: { address?: string }): Promise<LocalNetwork>;
  answer(options: Sender & { sdp: string }): Promise<void>;
  disconnect(options: Sender): Promise<void>;
  stop(options: { session: string }): Promise<void>;
  addListener(
    event: "signal",
    listener: (event: Signal) => void,
  ): Promise<PluginListenerHandle>;
}>("FcboardProjection");

type Connection = {
  sender: Sender;
  pc: RTCPeerConnection;
  timer: ReturnType<typeof setTimeout>;
  windowId?: string;
};

const startErrorKey = (error: unknown) =>
  (error as { code?: string } | null)?.code === "NETWORK"
    ? ("projection.networkError" as const)
    : ("projection.startError" as const);

type ProjectionErrorKey =
  | ReturnType<typeof startErrorKey>
  | "projection.connectionError";

function gatherIce(pc: RTCPeerConnection) {
  if (pc.iceGatheringState === "complete") {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === "complete") {
        done();
      }
    };
    const timer = setTimeout(done, 4000);
    pc.addEventListener("icegatheringstatechange", check);
  });
}

function sourceRatio(video: ProjectionSource) {
  const ratio =
    "position" in video
      ? video.width / video.height
      : video.videoWidth / video.videoHeight;
  return Number.isFinite(ratio) && ratio > 0 ? ratio : 16 / 9;
}

function attachProjection(
  api: FcboardImperativeAPI,
  video: ProjectionSource,
  onDisconnect: () => void,
) {
  const state = api.getAppState();
  const ratio = sourceRatio(video);
  const width = Math.min(state.width * 0.76, state.height * 0.68 * ratio, 900);
  const height = width / ratio;
  return openToolWindow(
    { id: projectionResourceId, title: t("projection.title"), html: "" },
    {
      projection: { owner: api.id, video, onDisconnect },
      bounds: {
        x: state.offsetLeft + (state.width - width) / 2,
        y: state.offsetTop + (state.height - height) / 2,
        width,
        height,
      },
    },
  ).ids[0];
}

function updateProjection(windowId: string, video: ProjectionSource) {
  const window = toolWindows().find(({ id }) => id === windowId);
  if (!window?.projection) {
    return;
  }
  const { bounds, projection } = window;
  const ratio = sourceRatio(video);
  let next = bounds;
  if (Math.abs(bounds.width - bounds.height * ratio) > 0.5) {
    const width = Math.min(
      Math.sqrt(bounds.width * bounds.height * ratio),
      innerWidth,
      innerHeight * ratio,
    );
    const height = width / ratio;
    next = {
      x: Math.max(
        0,
        Math.min(innerWidth - width, bounds.x + (bounds.width - width) / 2),
      ),
      y: Math.max(
        0,
        Math.min(innerHeight - height, bounds.y + (bounds.height - height) / 2),
      ),
      width,
      height,
    };
  }
  updateToolWindow(windowId, {
    bounds: next,
    projection: { ...projection, video },
  });
}

type ProjectionState = {
  open: boolean;
  enabled: boolean;
  phase:
    | "off"
    | "starting"
    | "waiting"
    | "connecting"
    | "live"
    | "unavailable"
    | "error";
  error?: string;
};

const inactive: ProjectionState = { open: false, enabled: false, phase: "off" };

export const ScreenProjection = ({ api }: { api: FcboardImperativeAPI }) => {
  const [request, setRequest] = useState<{ start: boolean } | null>(null);
  const stopReceivers = useRef<(() => Promise<void>) | undefined>(undefined);
  const startRequest = useRef<AbortController | null>(null);
  const supported =
    Capacitor.getPlatform() === "android" && !!api.setSceneProjection;
  const release = useCallback(() => {
    startRequest.current?.abort();
    setRequest(null);
  }, []);
  useEffect(() => {
    const state = () =>
      (classroomCommands.read("projection") as ProjectionState | undefined) ||
      inactive;
    const registrations = [
      classroomCommands.register(
        "projection.open",
        "Open the screen projection controls.",
        () => {
          setRequest({ start: false });
        },
      ),
      classroomCommands.register(
        "projection.inspect",
        "Read actual screen projection state. Waiting means ready for a remote sender; live means actual video is visible.",
        state,
      ),
      classroomCommands.register(
        "projection.start",
        "Start Android screen projection receivers and report their actual state. Waiting means ready to receive; starting means pending; live means a connected video stream.",
        async (args) => {
          const signal =
            args.signal instanceof AbortSignal ? args.signal : undefined;
          signal?.throwIfAborted();
          if (!supported) {
            throw new Error(t("projection.androidOnly"));
          }
          const ready = state();
          if (
            ready.enabled &&
            ["waiting", "connecting", "live"].includes(ready.phase)
          ) {
            return ready;
          }
          startRequest.current?.abort();
          const pending = new AbortController();
          startRequest.current = pending;
          const abort = () => pending.abort(signal?.reason);
          signal?.addEventListener("abort", abort, { once: true });
          try {
            return await new Promise<ProjectionState>((resolve, reject) => {
              const dispose = () => {
                unwatch();
                clearTimeout(timer);
                pending.signal.removeEventListener("abort", cancelled);
              };
              const cancelled = () => {
                dispose();
                reject(pending.signal.reason);
              };
              const unwatch = classroomCommands.watch("projection", () => {
                const current = state();
                if (
                  current.enabled &&
                  !["starting", "off"].includes(current.phase)
                ) {
                  dispose();
                  resolve(current);
                }
              });
              const timer = setTimeout(() => {
                dispose();
                resolve(state());
              }, 12000);
              pending.signal.addEventListener("abort", cancelled, {
                once: true,
              });
              setRequest({ start: true });
            });
          } finally {
            signal?.removeEventListener("abort", abort);
            if (startRequest.current === pending) {
              startRequest.current = null;
            }
          }
        },
      ),
      classroomCommands.register(
        "projection.stop",
        "Close the projection panel and stop the associated receivers and stream. Returns off after real teardown.",
        async () => {
          startRequest.current?.abort();
          try {
            await stopReceivers.current?.();
          } finally {
            release();
          }
          return inactive;
        },
      ),
    ];
    return () => {
      startRequest.current?.abort();
      registrations.forEach((unregister) => unregister());
    };
  }, [release, supported]);
  return request ? (
    <ProjectionSession
      api={api}
      request={request}
      release={release}
      supported={supported}
      stopReceivers={stopReceivers}
    />
  ) : null;
};

const ProjectionSession = ({
  api,
  request,
  release,
  supported,
  stopReceivers,
}: {
  api: FcboardImperativeAPI;
  request: { start: boolean };
  release: () => void;
  supported: boolean;
  stopReceivers: React.MutableRefObject<(() => Promise<void>) | undefined>;
}) => {
  const { t } = useI18n();
  const receiver = useRef<Receiver>(undefined);
  const connection = useRef<Connection>(undefined);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const nativeLive = useRef<{
    revision: number;
    protocol: NativeProtocol;
    windowId: string;
    video: NativeProjectionSurface;
  }>(undefined);
  const [native, setNative] = useState<NativeReceivers>();
  const [open, setOpen] = useState(true);
  const [enabled, setEnabled] = useState(request.start);
  const [foreground, setForeground] = useState(() => !document.hidden);
  const [web, setWeb] = useState<Receiver>();
  const [network, setNetwork] = useState<LocalNetwork>();
  const [webError, setWebError] = useState<ProjectionErrorKey>();
  const [nativeError, setNativeError] = useState(false);
  const [error, setError] = useState<ProjectionErrorKey>();
  const [stage, setStage] = useState<"idle" | "connecting" | "live">("idle");
  useEffect(() => {
    if (!enabled || !foreground || !supported) {
      return;
    }
    const session = crypto.randomUUID();
    let disposed = false;
    const dismissed = new Map<NativeProtocol, number>();
    const close = () => {
      const current = connection.current;
      const video = videoRef.current;
      const windowId = current?.windowId || nativeLive.current?.windowId;
      if (!current && !nativeLive.current) {
        return;
      }
      connection.current = undefined;
      if (nativeLive.current) {
        document.documentElement.classList.remove("fc-native-projection");
      }
      nativeLive.current = undefined;
      if (current) {
        clearTimeout(current.timer);
        current.pc.close();
      }
      if (video) {
        video.onresize = null;
        video.pause();
        video.srcObject = null;
        video.muted = true;
        video.remove();
        videoRef.current = null;
      }
      if (windowId) {
        closeToolWindow(windowId);
      }
      if (!disposed) {
        setStage("idle");
      }
    };
    const endWithError = (current: Connection) => {
      if (connection.current === current) {
        close();
        void projection.disconnect(current.sender).catch(() => {});
        setError("projection.connectionError");
        setOpen(true);
      }
    };
    const stopSender = () => {
      const current = connection.current;
      const source = nativeLive.current;
      source?.video.position(null);
      close();
      if (current) {
        void projection.disconnect(current.sender).catch(() => {});
      }
      if (source) {
        const { protocol, revision } = source;
        dismissed.set(protocol, revision);
        void nativeProjection
          .disconnect({ protocol, session, revision })
          .catch(() => {
            if (!disposed) {
              setNativeError(true);
            }
          });
      }
    };
    const disconnect = () => {
      stopSender();
      setOpen(true);
    };
    let latestRevision = 0;
    let minimumRevision = 0;
    const unwatch = watchNativeProjection(
      session,
      (receivers) => {
        latestRevision = Math.max(
          latestRevision,
          ...nativeProtocols.map((p) => receivers[p].revision),
        );
        setNative(receivers);
      },
      (protocol, revision) =>
        revision >= minimumRevision && dismissed.get(protocol) !== revision,
      (protocol, video, revision) => {
        if (connection.current) {
          stopSender();
        }
        minimumRevision = revision;
        if (nativeLive.current) {
          nativeLive.current.video = video;
          updateProjection(nativeLive.current.windowId, video);
          return;
        }
        document.documentElement.classList.add("fc-native-projection");
        nativeLive.current = {
          revision,
          protocol,
          video,
          windowId: attachProjection(api, video, disconnect),
        };
        setStage("live");
        setError(undefined);
        setOpen(false);
      },
      (protocol, replaced) => {
        if (nativeLive.current?.protocol === protocol) {
          if (replaced) {
            stopSender();
          } else {
            close();
          }
          if (!disposed) {
            setOpen(true);
          }
        }
      },
      () => setNativeError(true),
    );
    const answerOffer = async (active: Connection, sdp: string) => {
      const { pc, sender } = active;
      await pc.setRemoteDescription({ type: "offer", sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await gatherIce(pc);
      if (connection.current === active && pc.localDescription) {
        await projection.answer({ ...sender, sdp: pc.localDescription.sdp });
      }
    };
    const listener = projection.addListener("signal", async (event) => {
      if (disposed || session !== event.session) {
        return;
      }
      if (event.kind === "left") {
        if (connection.current?.sender.sender === event.sender) {
          close();
          setOpen(true);
        }
        return;
      }
      if (event.kind === "restart") {
        const active = connection.current;
        if (!active || active.sender.sender !== event.sender) {
          void projection.disconnect(event).catch(() => {});
          return;
        }
        try {
          await answerOffer(active, event.sdp);
        } catch {
          endWithError(active);
        }
        return;
      }
      if (connection.current) {
        void projection.disconnect(event).catch(() => {});
        return;
      }
      minimumRevision = latestRevision + 1;
      if (nativeLive.current) {
        stopSender();
      }
      const video = document.createElement("video");
      video.playsInline = true;
      video.className = "fc-projection__video";
      video.setAttribute("aria-hidden", "true");
      document.body.appendChild(video);
      videoRef.current = video;
      let current: Connection | undefined;
      try {
        const sender = { session: event.session, sender: event.sender };
        const pc = new RTCPeerConnection({ iceServers: [] });
        const active: Connection = {
          sender,
          pc,
          timer: setTimeout(() => endWithError(active), 20000),
        };
        current = active;
        connection.current = active;
        setStage("connecting");
        setError(undefined);
        video.onresize = () => {
          if (connection.current === active && active.windowId) {
            updateProjection(active.windowId, video);
          }
        };
        const stream = new MediaStream();
        pc.ontrack = ({ track }) => {
          if (connection.current !== active) {
            return;
          }
          stream.addTrack(track);
          if (track.kind !== "video") {
            return;
          }
          track.addEventListener(
            "ended",
            () => {
              if (connection.current === active) {
                close();
                setOpen(true);
                void projection.disconnect(sender).catch(() => {});
              }
            },
            { once: true },
          );
          const onPlaying = () => {
            if (connection.current !== active || active.windowId) {
              return;
            }
            clearTimeout(active.timer);
            active.windowId = attachProjection(api, video, disconnect);
            setStage("live");
            setOpen(false);
          };
          video.srcObject = stream;
          void video
            .play()
            .then(onPlaying)
            .catch(() => endWithError(active));
        };
        pc.onconnectionstatechange = () => {
          if (connection.current !== active) {
            return;
          }
          if (
            pc.connectionState === "failed" ||
            pc.connectionState === "disconnected"
          ) {
            clearTimeout(active.timer);
            active.timer = setTimeout(() => endWithError(active), 25000);
          } else if (pc.connectionState === "connected" && active.windowId) {
            clearTimeout(active.timer);
          }
        };
        await answerOffer(active, event.sdp);
      } catch {
        if (current) {
          endWithError(current);
        } else {
          video.remove();
          videoRef.current = null;
          void projection.disconnect(event).catch(() => {});
          setError("projection.connectionError");
          setOpen(true);
        }
      }
    });
    let networkTimer: ReturnType<typeof setTimeout>;
    let openingWeb: Promise<Receiver> | undefined;
    const refreshWeb = async () => {
      try {
        const current = receiver.current;
        const nextNetwork = await projection.network({
          address: current?.address,
        });
        if (disposed) {
          return;
        }
        setNetwork(nextNetwork);
        if (current && current.address !== nextNetwork.address) {
          receiver.current = undefined;
          setWeb(undefined);
          if (connection.current) {
            close();
          }
          await projection.stop(current);
        }
        if (disposed) {
          return;
        }
        if (!nextNetwork.address) {
          setWebError("projection.networkError");
        } else if (!receiver.current) {
          openingWeb = projection.start({ session });
          const next = await openingWeb;
          if (disposed) {
            await projection.stop(next);
          } else {
            receiver.current = next;
            setWeb(next);
            setWebError(undefined);
          }
        }
      } catch (failure) {
        if (!disposed) {
          setWebError(startErrorKey(failure));
        }
      } finally {
        if (!disposed) {
          networkTimer = setTimeout(() => void refreshWeb(), 3000);
        }
      }
    };
    void listener
      .then(() => {
        if (!disposed) {
          void refreshWeb();
        }
      })
      .catch((failure) => {
        if (!disposed) {
          setWebError(startErrorKey(failure));
        }
      });
    const startNative = async () => {
      // Capacitor permission requests share the foreground Activity.
      for (const protocol of [
        "airplay",
        "dlna",
        "cast",
        "miracast",
        "castplus",
      ] as const) {
        if (disposed) {
          return;
        }
        try {
          await nativeProjection.start({ protocol, session });
        } catch (failure) {
          if (
            !disposed &&
            (failure as { code?: string }).code !== "UNAVAILABLE"
          ) {
            setNativeError(true);
          }
        }
      }
    };
    const openingNative = startNative();
    let stopped: Promise<void> | undefined;
    const stop = () =>
      (stopped ||= (async () => {
        disposed = true;
        clearTimeout(networkTimer);
        unwatch();
        close();
        receiver.current = undefined;
        await Promise.allSettled([openingNative, openingWeb]);
        const results = await Promise.allSettled([
          ...nativeProtocols.map((protocol) =>
            nativeProjection.stop({ protocol, session }),
          ),
          projection.stop({ session }),
          listener
            .then((subscription) => subscription.remove())
            .catch(() => {}),
        ]);
        const failure = results.find(
          (result): result is PromiseRejectedResult =>
            result.status === "rejected" &&
            !["UNAVAILABLE", "UNIMPLEMENTED"].includes(result.reason?.code),
        );
        if (failure) {
          throw failure.reason;
        }
      })());
    stopReceivers.current = stop;
    return () => {
      if (stopReceivers.current === stop) {
        stopReceivers.current = undefined;
      }
      void stop().catch(() => {});
    };
  }, [api, enabled, foreground, stopReceivers, supported]);

  useEffect(() => {
    setOpen(true);
    if (request.start) {
      setEnabled(true);
    }
  }, [request]);

  useEffect(() => {
    if (!supported || !open || enabled) {
      return;
    }
    let disposed = false;
    void projection
      .network({})
      .then((next) => {
        if (!disposed) {
          setNetwork(next);
        }
      })
      .catch(() => {
        if (!disposed) {
          setNetwork(undefined);
        }
      });
    return () => {
      disposed = true;
    };
  }, [enabled, open, supported]);

  useEffect(() => {
    const visibility = () => {
      setForeground(!document.hidden);
      if (document.hidden) {
        setWeb(undefined);
        setWebError(undefined);
        setError(undefined);
        setNative(undefined);
        setNativeError(false);
        setStage("idle");
      }
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", release);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", release);
    };
  }, [release]);

  const toggleReception = (active: boolean) => {
    setEnabled(active);
    setError(undefined);
    setWeb(undefined);
    setWebError(undefined);
    setNative(undefined);
    setNativeError(false);
    setStage("idle");
  };

  const dismiss = () => {
    if (enabled) {
      setOpen(false);
    } else {
      release();
    }
  };
  const readyNames = nativeProtocols
    .map((protocol) => native?.[protocol])
    .filter(
      (engine) =>
        engine &&
        [
          "waiting",
          "connecting",
          "connected",
          "p2pGroup",
          "systemManaged",
        ].includes(engine.state),
    );
  const ready = !!web || readyNames.length > 0;
  const nativeConnecting = readyNames.some(
    (engine) => engine?.state === "connecting",
  );
  const status: ProjectionState = {
    open,
    enabled,
    phase: !supported
      ? "unavailable"
      : !enabled
      ? "off"
      : stage === "live"
      ? "live"
      : stage === "connecting" || nativeConnecting
      ? "connecting"
      : ready
      ? "waiting"
      : error || webError || nativeError
      ? "error"
      : "starting",
    error:
      error || webError || (nativeError ? "projection.nativeError" : undefined),
  };
  const statusRef = useRef(status);
  statusRef.current = status;
  useEffect(
    () => classroomCommands.context("projection", () => statusRef.current),
    [],
  );
  useEffect(
    () => classroomCommands.changed("projection"),
    [status.open, status.enabled, status.phase, status.error],
  );
  const playingTitle = readyNames.find(
    (engine) => engine?.state === "connected" && engine.audio,
  );
  const networkName =
    network?.name ||
    (network?.transport === "wifi"
      ? "Wi-Fi"
      : network?.transport === "ethernet"
      ? t("projection.ethernet")
      : "");

  return (
    <>
      {open && (
        <MaterialPanel
          centered
          onDismiss={dismiss}
          className="fc-share-qr-dialog fc-projection"
          aria-label={t("projection.title")}
        >
          <header>
            <h2>
              <FactoryIcon name="media" />
              {t("projection.title")}
            </h2>
            <button
              type="button"
              aria-label={t("buttons.close")}
              onClick={dismiss}
            >
              ×
            </button>
          </header>
          <div className="fc-qr-content">
            <label className="fc-qr-protection">
              <span>{t("projection.start")}</span>
              <span className="fc-qr-switch">
                <input
                  type="checkbox"
                  role="switch"
                  checked={enabled}
                  disabled={!supported}
                  onChange={(event) => toggleReception(event.target.checked)}
                />
                <span className="fc-qr-switch-track" aria-hidden="true" />
              </span>
            </label>
            <div className="fc-qr-image fc-projection__qr" role="status">
              {web ? (
                <QRCode key={web.url} value={web.url} />
              ) : (
                <span>
                  {t(
                    !supported
                      ? "projection.androidOnly"
                      : !enabled
                      ? "projection.off"
                      : webError || "projection.starting",
                  )}
                </span>
              )}
            </div>
            <p className="fc-projection__network">
              {[networkName, network?.address].filter(Boolean).join(" · ") ||
                t("projection.networkError")}
            </p>
            {enabled && (ready || stage === "connecting") && (
              <p role="status">
                {stage === "connecting" || nativeConnecting
                  ? t("projection.connecting")
                  : playingTitle
                  ? playingTitle.title || t("projection.audioPlayback")
                  : [
                      ...new Set(
                        readyNames
                          .map((engine) => engine?.name)
                          .filter(Boolean),
                      ),
                    ].join(" · ") || t("projection.waiting")}
              </p>
            )}
            {enabled &&
              (error ||
                nativeError ||
                nativeProtocols.some(
                  (protocol) => native?.[protocol].state === "error",
                )) && (
                <p className="fc-projection__error" role="alert">
                  {t(error || "projection.nativeError")}
                </p>
              )}
            {enabled && native?.miracast.state === "p2pGroup" && (
              <p>{t("projection.miracastGroup")}</p>
            )}
            {enabled && native?.miracast.state === "systemManaged" && (
              <p>{t("projection.miracastSystemManaged")}</p>
            )}
            {enabled && native?.miracast.state === "unavailable" && (
              <p>{t("projection.miracastUnavailable")}</p>
            )}
          </div>
        </MaterialPanel>
      )}
    </>
  );
};
