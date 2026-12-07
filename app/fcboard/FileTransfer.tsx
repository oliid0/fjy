import { useEffect, useRef, useState } from "react";
import {
  CloseIcon,
  TrashIcon,
  chevronLeftIcon,
  historyIcon,
  file as attachmentIcon,
  saveAs,
} from "@fcboard/fcboard/components/icons";
import { FactoryIcon } from "@fcboard/fcboard/components/FactoryIcon";
import { useI18n } from "@fcboard/fcboard/i18n";

import type { TranslationKeys } from "@fcboard/fcboard/i18n";

import { QRCode } from "../share/QRCode";

import { classroomCommands } from "./commands";
import { boardFileKind, imageFileType, mediaFileType } from "./fileTypes";
import { MaterialPanel } from "./MaterialPanel";
import { openFileTransferRoom } from "./fileTransferRoom";
import {
  chooseTransferFiles,
  deleteTransfers,
  hasNearbyTransfer,
  quickTransfer,
  readTransfer,
  saveTransfers,
  transferHistory,
} from "./fileTransferStorage";

import "./FileTransfer.scss";

import type {
  NearbyPeer,
  OutgoingFile,
  ReceivedFile,
  TransferEvent,
} from "./fileTransferStorage";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";

const sendIcon = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m22 2-7 20-4-9-9-4 20-7Zm0 0L11 13" />
  </svg>
);
const selectIcon = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="4" y="4" width="16" height="16" rx="3" />
    <path d="m8 12 2.5 2.5L16 9" />
  </svg>
);

type Offer = {
  event: TransferEvent & { kind: "offer" };
  answer: (accept: boolean) => void | Promise<void>;
};
type TransferText = TranslationKeys extends infer Key
  ? Key extends `fcboard.transfer.${infer Label}`
    ? Label
    : never
  : never;
type Progress = Pick<TransferEvent, "offset" | "size">;
const readableSize = (size: number, locale: string) => {
  const unit =
    size >= 1000000000
      ? (["GB", 1000000000] as const)
      : size >= 1000000
      ? (["MB", 1000000] as const)
      : size >= 1000
      ? (["kB", 1000] as const)
      : (["B", 1] as const);
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(
    size / unit[1],
  )} ${unit[0]}`;
};

function HistoryRow({
  children,
  deleteLabel,
  disabled,
  onDelete,
  onSelect,
}: {
  children: ReactNode;
  deleteLabel: string;
  disabled: boolean;
  onDelete(): void;
  onSelect(): void;
}) {
  const [revealed, setRevealed] = useState(false);
  const pointer = useRef<{
    id: number;
    x: number;
    y: number;
    captured: boolean;
  }>(undefined);
  const start = (event: ReactPointerEvent<HTMLElement>) => {
    if (
      !disabled &&
      event.isPrimary &&
      event.button === 0 &&
      !(event.target as HTMLElement).closest("button,input")
    ) {
      pointer.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        captured: false,
      };
    }
  };
  const move = (event: ReactPointerEvent<HTMLElement>) => {
    const current = pointer.current;
    if (!current || current.id !== event.pointerId) {
      return;
    }
    const x = event.clientX - current.x;
    const y = event.clientY - current.y;
    if (Math.abs(y) > 16 && Math.abs(x) < Math.abs(y)) {
      pointer.current = undefined;
    } else if (!current.captured && Math.abs(x) > 18) {
      current.captured = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };
  const finish = (event: ReactPointerEvent<HTMLElement>) => {
    const current = pointer.current;
    pointer.current = undefined;
    if (!current || current.id !== event.pointerId) {
      return;
    }
    const delta = event.clientX - current.x;
    if (Math.abs(delta) >= 38) {
      setRevealed(delta < 0);
    }
  };
  return (
    <li className="fc-file-history-row" data-revealed={revealed && !disabled}>
      {revealed && !disabled && (
        <button
          className="fc-file-swipe-delete"
          type="button"
          onClick={onDelete}
          aria-label={deleteLabel}
        >
          {TrashIcon}
          <span>{deleteLabel}</span>
        </button>
      )}
      <article
        className="fc-file-history-card"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={() => {
          pointer.current = undefined;
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          onSelect();
        }}
      >
        {children}
      </article>
    </li>
  );
}

const TransferWindow = ({
  visible,
  dismiss,
}: {
  visible: boolean;
  dismiss: (keepSession: boolean) => void;
}) => {
  const { t, langCode } = useI18n();
  const text = (key: TransferText) => t(`fcboard.transfer.${key}`);
  const [view, setView] = useState<"receive" | "history" | "send">("receive");
  const [enabled, setEnabled] = useState(false);
  const [qr, setQr] = useState("");
  const [qrError, setQrError] = useState(false);
  const [nearbyError, setNearbyError] = useState(false);
  const [peers, setPeers] = useState<NearbyPeer[]>([]);
  const [outgoing, setOutgoing] = useState<OutgoingFile[]>([]);
  const [history, setHistory] = useState<ReceivedFile[]>();
  const [recent, setRecent] = useState<ReceivedFile[]>([]);
  const [selected, setSelected] = useState<string[] | undefined>();
  const [offer, setOffer] = useState<Offer>();
  const [progress, setProgress] = useState<Progress>();
  const [sending, setSending] = useState<Progress & { pin?: string }>();
  const [pinFor, setPinFor] = useState<NearbyPeer>();
  const [pin, setPin] = useState("");
  const [status, setStatus] = useState<TransferText | "">("");
  const [error, setError] = useState<TransferText | "">("");
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const incoming = useRef<string>(undefined);
  const waiting = useRef<Offer>(undefined);
  const busyRef = useRef(false);
  const accepting = useRef(false);
  const requestedBluetooth = useRef(false);
  const receiveEnabled = useRef(false);
  receiveEnabled.current = enabled;
  const mounted = useRef(true);
  const nearby = hasNearbyTransfer();

  const recordOffer = (next: Offer) => {
    if (!receiveEnabled.current || incoming.current || waiting.current) {
      void Promise.resolve()
        .then(() => next.answer(false))
        .catch(() => {});
      return;
    }
    waiting.current = next;
    setOffer(next);
    setError("");
  };
  const onEvent = (event: TransferEvent) => {
    if (event.kind === "sending") {
      setSending((previous) => ({ ...event, pin: event.pin ?? previous?.pin }));
      return;
    }
    const current = incoming.current;
    if (event.kind === "cancelled" && waiting.current?.event.id === event.id) {
      waiting.current = undefined;
      setOffer(undefined);
    }
    if (current !== event.id) {
      return;
    }
    if (event.kind === "progress") {
      setProgress(event);
    } else if (event.kind === "received") {
      if (receiveEnabled.current && visible) {
        setRecent((files) => [...files, event.file]);
      }
      setHistory((files) => (files ? [event.file, ...files] : files));
    } else if (
      event.kind === "done" ||
      event.kind === "cancelled" ||
      event.kind === "error"
    ) {
      incoming.current = undefined;
      setProgress(undefined);
      if (event.kind === "error") {
        setError("failed");
      }
    }
  };

  const handlers = useRef({ recordOffer, onEvent });
  handlers.current = { recordOffer, onEvent };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!nearby) {
      return;
    }
    let stopped = false;
    const listener = quickTransfer.addListener("transfer", (event) => {
      if (stopped) {
        return;
      }
      if (event.kind === "offer") {
        handlers.current.recordOffer({
          event,
          answer: (accept) => quickTransfer.answer({ id: event.id, accept }),
        });
      } else {
        handlers.current.onEvent(event);
      }
    });
    void listener.catch(() => {
      if (!stopped) {
        setNearbyError(true);
      }
    });
    return () => {
      stopped = true;
      void listener
        .then((subscription) => subscription.remove())
        .catch(() => {});
      void quickTransfer.release().catch(() => {});
    };
  }, [nearby]);

  const scanning = view === "send" && (visible || !!sending);
  const discover = nearby && (enabled || scanning);
  useEffect(() => {
    if (!nearby) {
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    setNearbyError(false);
    const refresh = async () => {
      try {
        await quickTransfer.start({
          receiving: enabled,
          discovering: scanning,
        });
        if (!stopped && scanning) {
          const { peers } = await quickTransfer.peers();
          if (!stopped) {
            setPeers(peers);
            setNearbyError(false);
          }
        }
      } catch {
        if (!stopped) {
          setNearbyError(true);
          setPeers([]);
        }
      } finally {
        if (!stopped) {
          timer = setTimeout(() => void refresh(), 3000);
        }
      }
    };
    if (discover) {
      if (!requestedBluetooth.current) {
        requestedBluetooth.current = true;
        void quickTransfer.bluetooth().catch(() => {});
      }
      void refresh();
    } else {
      setPeers([]);
      void quickTransfer.stop().catch(() => {});
    }
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [discover, enabled, nearby, scanning]);

  const mode =
    view === "send"
      ? outgoing.length
        ? "download"
        : undefined
      : enabled
      ? "upload"
      : undefined;
  useEffect(() => {
    setQr("");
    setQrError(false);
    if (!mode) {
      return;
    }
    if (!nearby && typeof RTCPeerConnection !== "function") {
      setQrError(true);
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const failed = (retry: boolean) => {
      if (controller.signal.aborted) {
        return;
      }
      setQrError(true);
      if (retry) {
        setQr("");
        clearTimeout(timer);
        timer = setTimeout(connect, 4500);
      }
    };
    const connect = () => {
      void openFileTransferRoom({
        outgoing: mode === "download" ? outgoing : undefined,
        signal: controller.signal,
        offer: (event, answer) =>
          handlers.current.recordOffer({ event, answer }),
        event: (event) => {
          if (!controller.signal.aborted || event.kind === "cancelled") {
            handlers.current.onEvent(event);
          }
        },
        fail: (offline) => failed(offline),
      }).then(
        (url) => {
          if (!controller.signal.aborted) {
            setQr(url);
            setQrError(false);
          }
        },
        () => failed(true),
      );
    };
    connect();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [mode, nearby, outgoing]);

  useEffect(
    () => () => {
      for (const { preview } of outgoing) {
        if (preview?.startsWith("blob:")) {
          URL.revokeObjectURL(preview);
        }
      }
    },
    [outgoing],
  );

  useEffect(() => {
    if (view !== "history") {
      return;
    }
    let active = true;
    setHistory(undefined);
    void transferHistory().then(
      (files) => {
        if (active) {
          setHistory(files);
        }
      },
      () => {
        if (active) {
          setHistory([]);
          setError("historyError");
        }
      },
    );
    return () => {
      active = false;
    };
  }, [view]);

  const perform = async (
    action: () => Promise<void>,
    errorKey: TransferText = "failed",
  ) => {
    if (busyRef.current) {
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await action();
    } catch {
      if (mounted.current) {
        setError(errorKey);
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) {
        setBusy(false);
      }
    }
  };
  const answer = (accept: boolean) => {
    const current = waiting.current;
    if (!current || accepting.current) {
      return;
    }
    accepting.current = true;
    waiting.current = undefined;
    setOffer(undefined);
    if (accept) {
      incoming.current = current.event.id;
      setProgress(current.event);
    }
    void Promise.resolve()
      .then(() => current.answer(accept))
      .catch(() => {
        incoming.current = undefined;
        setProgress(undefined);
        setError("failed");
      })
      .finally(() => {
        accepting.current = false;
      });
  };
  const toggle = (value: boolean) => {
    if (!value) {
      answer(false);
      incoming.current = undefined;
      setProgress(undefined);
      setRecent([]);
    }
    setError("");
    setEnabled(value);
  };
  const navigate = (next: typeof view) => {
    setView(next);
    setError("");
    setStatus("");
    setSelected(undefined);
    setPinFor(undefined);
  };
  const close = () => {
    setRecent([]);
    if (view === "history") {
      navigate("receive");
    }
    dismiss(enabled || mode === "download");
  };
  const remove = (files: ReceivedFile[]) =>
    perform(async () => {
      await deleteTransfers(files);
      const ids = new Set(files.map((file) => file.id));
      setRecent((items) => items.filter((item) => !ids.has(item.id)));
      setHistory((items) => items?.filter((item) => !ids.has(item.id)));
      setSelected(undefined);
    }, "deleteError");
  const save = (files: ReceivedFile[]) =>
    perform(async () => {
      if (!(await saveTransfers(files))) {
        return;
      }
      const ids = new Set(files.map((file) => file.id));
      setRecent((items) => items.filter((item) => !ids.has(item.id)));
      setSelected(undefined);
    }, "saveError");
  const open = (file: ReceivedFile) =>
    perform(async () => {
      const kind = boardFileKind(file);
      setOpening(true);
      try {
        const mime = mediaFileType(file);
        const args =
          file.uri && kind === "playback"
            ? {
                playbackKey: (
                  await quickTransfer.playback({ id: file.id, mime })
                ).key,
                title: file.name,
                video: mime.startsWith("video/"),
              }
            : {
                source:
                  file.uri && kind === "document"
                    ? await quickTransfer.document({ id: file.id })
                    : await readTransfer(file),
              };
        await classroomCommands.execute({ name: "files.openTransfer", args });
        if (mounted.current) {
          close();
        }
      } finally {
        if (mounted.current) {
          setOpening(false);
        }
      }
    }, "openError");
  const send = (peer: NearbyPeer, password?: string) =>
    perform(async () => {
      setSending({ size: 0, offset: 0 });
      try {
        await quickTransfer.send({
          peer: peer.id,
          ids: outgoing.map(({ file }) => file.id),
          pin: password,
        });
        setPinFor(undefined);
        setStatus("sent");
      } catch (failure) {
        if (failure instanceof Error && failure.message === "PIN_REQUIRED") {
          setPinFor(peer);
          setPin("");
          return;
        }
        throw failure;
      } finally {
        setSending(undefined);
      }
    });
  const icon = (
    label: string,
    artwork: ReactNode,
    click: () => void,
    disabled = false,
  ) => (
    <button
      className="fc-file-icon"
      type="button"
      aria-label={label}
      title={label}
      onClick={click}
      disabled={disabled}
    >
      {artwork}
    </button>
  );
  const fileActions = (file: ReceivedFile, historyRow: boolean) => (
    <span className="fc-file-actions">
      {!!boardFileKind(file) && (
        <button type="button" disabled={busy} onClick={() => void open(file)}>
          {t("buttons.load")}
        </button>
      )}
      {(historyRow || !boardFileKind(file)) && (
        <button type="button" disabled={busy} onClick={() => void save([file])}>
          {text("saveAs")}
        </button>
      )}
    </span>
  );
  const locale = langCode.startsWith("__test__") ? "en" : langCode;
  const date = new Intl.DateTimeFormat(locale, {
    dateStyle: "short",
    timeStyle: "short",
  });
  const selection =
    history?.filter((file) => selected?.includes(file.id)) || [];
  const qrBlock = (
    <div className="fc-file-qr" role="status">
      {qr ? (
        <QRCode key={qr} value={qr} />
      ) : (
        <span>{text(qrError ? "qrError" : "qrLoading")}</span>
      )}
    </div>
  );
  const tally = (value: Progress) => (
    <progress
      aria-label={text("progress")}
      max={value.size || 1}
      value={value.size ? value.offset : undefined}
    />
  );
  if (!visible) {
    return null;
  }
  return (
    <MaterialPanel
      centered
      open={!opening}
      keepMounted
      onDismiss={close}
      className="fc-share-qr-dialog fc-file-transfer"
      aria-label={text(view === "receive" ? "title" : view)}
    >
      <header>
        {view !== "receive" &&
          icon(
            t("fcboard.back"),
            chevronLeftIcon,
            () => navigate("receive"),
            busy,
          )}
        <h2>{text(view === "receive" ? "title" : view)}</h2>
        {view === "receive" &&
          icon(
            text("send"),
            sendIcon,
            () => navigate("send"),
            !!offer || !!progress,
          )}
        {view === "receive" &&
          icon(text("history"), historyIcon, () => navigate("history"))}
        {view === "history" &&
          icon(
            text("select"),
            selectIcon,
            () => setSelected(selected ? undefined : []),
            busy || !history?.length,
          )}
        {icon(t("buttons.close"), CloseIcon, close)}
        {view === "history" && selected && (
          <>
            {icon(
              text("delete"),
              TrashIcon,
              () => void remove(selection),
              busy || !selection.length,
            )}
            {icon(
              text("saveAs"),
              saveAs,
              () => void save(selection),
              busy || !selection.length,
            )}
          </>
        )}
      </header>
      {view === "receive" && (
        <div className="fc-file-section">
          <label className="fc-qr-protection">
            <span>{text("receive")}</span>
            <span className="fc-qr-switch">
              <input
                type="checkbox"
                role="switch"
                checked={enabled}
                onChange={(event) => toggle(event.target.checked)}
              />
              <span className="fc-qr-switch-track" aria-hidden="true" />
            </span>
          </label>
          {offer && (
            <div className="fc-file-offer">
              <div>
                {offer.event.name && <strong>{offer.event.name}</strong>}
                {offer.event.pin && (
                  <span>
                    {text("verificationCode")} {offer.event.pin}
                  </span>
                )}
                {offer.event.files.map((file) => (
                  <span key={file.id}>{file.name}</span>
                ))}
              </div>
              <button type="button" onClick={() => answer(true)}>
                {text("accept")}
              </button>
              <button type="button" onClick={() => answer(false)}>
                {text("reject")}
              </button>
            </div>
          )}
          {progress && tally(progress)}
          {!!recent.length && (
            <ul className="fc-file-recent">
              {recent.map((file) => (
                <li key={file.id}>
                  <span>{file.name}</span>
                  {fileActions(file, false)}
                </li>
              ))}
            </ul>
          )}
          {enabled && qrBlock}
          {enabled && nearbyError && <p role="status">{text("nearbyError")}</p>}
        </div>
      )}
      {view === "history" && (
        <div className="fc-file-section">
          {!history && <p role="status">{text("loading")}</p>}
          {history?.length === 0 && <p role="status">{text("emptyHistory")}</p>}
          {!!history?.length && (
            <ul className="fc-file-history">
              {history.map((file) => {
                const select = () =>
                  setSelected((ids) =>
                    ids?.includes(file.id)
                      ? ids.filter((id) => id !== file.id)
                      : [...(ids || []), file.id],
                  );
                return (
                  <HistoryRow
                    key={file.id}
                    disabled={!!selected || busy}
                    deleteLabel={text("delete")}
                    onDelete={() => void remove([file])}
                    onSelect={select}
                  >
                    {selected && (
                      <input
                        type="checkbox"
                        aria-label={file.name}
                        checked={selected.includes(file.id)}
                        onChange={select}
                      />
                    )}
                    <FactoryIcon name="open" />
                    <span
                      className="fc-file-description"
                      onClick={selected ? select : undefined}
                    >
                      <strong>{file.name}</strong>
                      <small>{date.format(file.modified)}</small>
                    </span>
                    <span className="fc-file-size">
                      {readableSize(file.size, locale)}
                    </span>
                    {!selected && fileActions(file, true)}
                  </HistoryRow>
                );
              })}
            </ul>
          )}
        </div>
      )}
      {view === "send" && (
        <div className="fc-file-section">
          <button
            className="fc-file-choose"
            type="button"
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                const files = await chooseTransferFiles();
                if (files && mounted.current) {
                  setOutgoing(files);
                } else {
                  for (const { preview } of files || []) {
                    if (preview?.startsWith("blob:")) {
                      URL.revokeObjectURL(preview);
                    }
                  }
                }
              })
            }
          >
            {text("choose")}
          </button>
          {!!outgoing.length && (
            <>
              <ul className="fc-file-outgoing">
                {outgoing.map(({ file, preview }) => (
                  <li key={file.id}>
                    {preview && imageFileType(file) ? (
                      <img src={preview} alt="" />
                    ) : preview && mediaFileType(file).startsWith("video/") ? (
                      <video src={preview} preload="auto" muted playsInline />
                    ) : (
                      attachmentIcon
                    )}
                    <span title={file.name}>{file.name}</span>
                  </li>
                ))}
              </ul>
              {qrBlock}
              {nearby && (
                <>
                  <h3>{text("nearby")}</h3>
                  {nearbyError ? (
                    <p role="status">{text("nearbyError")}</p>
                  ) : (
                    !peers.length && <p role="status">{text("noPeers")}</p>
                  )}
                  <ul className="fc-file-peers">
                    {peers.map((peer) => (
                      <li key={peer.id}>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void send(peer)}
                        >
                          {peer.name}
                          <small>{peer.protocol}</small>
                        </button>
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void perform(() =>
                        quickTransfer.share({
                          ids: outgoing.map(({ file }) => file.id),
                        }),
                      )
                    }
                  >
                    {text("systemShare")}
                  </button>
                </>
              )}
            </>
          )}
          {pinFor && (
            <form
              className="fc-file-offer"
              onSubmit={(event) => {
                event.preventDefault();
                void send(pinFor, pin);
              }}
            >
              <label>
                {text("pin")}
                <input
                  inputMode="numeric"
                  pattern="[0-9]{1,12}"
                  value={pin}
                  onChange={(event) => setPin(event.target.value)}
                  required
                />
              </label>
              <button type="submit" disabled={busy}>
                {text("send")}
              </button>
            </form>
          )}
          {sending?.pin && (
            <p role="status">
              {text("verificationCode")} {sending.pin}
            </p>
          )}
          {sending && tally(sending)}
        </div>
      )}
      {status && <p role="status">{text(status)}</p>}
      {error && (
        <p className="fc-file-error" role="alert">
          {text(error)}
        </p>
      )}
    </MaterialPanel>
  );
};

export const FileTransfer = () => {
  const [window, setWindow] = useState<"open" | "hidden">();
  useEffect(
    () =>
      classroomCommands.register("files.transfer", "@internal", () => {
        setWindow("open");
        return { open: true };
      }),
    [],
  );
  return window ? (
    <TransferWindow
      visible={window === "open"}
      dismiss={(keepSession) => setWindow(keepSession ? "hidden" : undefined)}
    />
  ) : null;
};
