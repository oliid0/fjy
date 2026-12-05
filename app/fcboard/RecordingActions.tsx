import { useEffect, useRef, useState } from "react";
import { downloadIcon } from "@fcboard/fcboard/components/icons";
import Button from "@mui/material/Button";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import { Capacitor } from "@capacitor/core";
import { t } from "@fcboard/fcboard/i18n";

import { QRCode } from "../share/QRCode";

import { MaterialPanel } from "./MaterialPanel";
import { TransientMessage } from "./TransientMessage";
import {
  prepareRecordingPackage,
  recordingFiles,
  saveRecordingFiles,
  saveRecordingMedia,
} from "./recordingExport";

import type { Recording } from "./recording";

const actionIcon = (path: string) => (
  <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
    <path
      d={path}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
const saveAs = actionIcon("M4 5h12l4 4v10H4zM8 5v5h7V5M8 19v-5h8v5");
const shareCode = actionIcon(
  "M3 3h6v6H3zm12 0h6v6h-6zM3 15h6v6H3zm12 0h3v3h3v3h-6z",
);

export const RecordingActions = ({
  recording,
  library = false,
  compact = false,
}: {
  recording: Recording;
  library?: boolean;
  compact?: boolean;
}) => {
  const native = Capacitor.isNativePlatform();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [urls, setUrls] = useState<string[]>([]);
  const [downloadMenu, setDownloadMenu] = useState<HTMLElement | null>(null);
  const [downloads, setDownloads] = useState<{ name: string; url: string }[]>(
    [],
  );
  const pending = useRef<AbortController | undefined>(undefined);
  const prepared = useRef<
    Awaited<ReturnType<typeof prepareRecordingPackage>> | undefined
  >(undefined);
  useEffect(() => {
    setUrls([]);
    setDownloadMenu(null);
    return () => {
      pending.current?.abort();
      const current = prepared.current;
      prepared.current = undefined;
      void current?.close().catch(() => {});
    };
  }, [recording]);
  useEffect(() => {
    if (!downloadMenu) {
      setDownloads([]);
      return;
    }
    const files = recordingFiles(recording).map((file) => ({
      name: file.name,
      url: URL.createObjectURL(file),
    }));
    setDownloads(files);
    return () => files.forEach((file) => URL.revokeObjectURL(file.url));
  }, [downloadMenu, recording]);
  const closeShare = () => {
    setUrls([]);
    const current = prepared.current;
    prepared.current = undefined;
    void current?.close().catch(() => {});
  };
  useEffect(() => {
    if (!urls.length) {
      return;
    }
    const timer = setTimeout(closeShare, 600000);
    return () => clearTimeout(timer);
  }, [urls]);
  const run = async (action: "save" | "share" | "media") => {
    if (pending.current) {
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      if (!native) {
        if (action === "share") {
          await navigator.share({ files: recordingFiles(recording) });
          return;
        }
        await (action === "media"
          ? saveRecordingMedia(recording)
          : saveRecordingFiles(recording));
        return;
      }
      const resource =
        prepared.current ||
        (await prepareRecordingPackage(recording, controller.signal));
      if (controller.signal.aborted) {
        await resource.close();
        controller.signal.throwIfAborted();
      }
      prepared.current = resource;
      if (action === "share") {
        const result = await prepared.current.share();
        controller.signal.throwIfAborted();
        setUrls(result.urls);
      } else {
        await prepared.current.save(
          action === "media" && !recording.cameraBlob,
        );
      }
    } catch (failure) {
      if (
        !controller.signal.aborted &&
        (failure as Error).name !== "AbortError"
      ) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    } finally {
      if (pending.current === controller) {
        pending.current = undefined;
        setBusy(false);
      }
    }
  };
  const ready = !!recording.blob.size;
  return (
    <>
      <div className={compact ? "fc-recording-header-actions" : "fc-actions"}>
        {!library && (
          <>
            <Button
              aria-label={t("buttons.saveAs")}
              title={t("buttons.saveAs")}
              disabled={busy || !ready}
              onClick={() => void run("save")}
            >
              {compact ? saveAs : t("buttons.saveAs")}
            </Button>
            <Button
              aria-label={t("fcboard.download_recording")}
              title={t("fcboard.download_recording")}
              disabled={busy || !ready}
              onClick={() => void run("media")}
            >
              {compact ? downloadIcon : t("fcboard.download_recording")}
            </Button>
          </>
        )}
        {(native || typeof navigator.share === "function") && (
          <Button
            aria-label={t(native ? "fcboard.qr_share" : "labels.share")}
            title={t(native ? "fcboard.qr_share" : "labels.share")}
            disabled={busy || !ready}
            onClick={() => void run("share")}
          >
            {compact
              ? shareCode
              : t(native ? "fcboard.qr_share" : "labels.share")}
          </Button>
        )}
        {busy && (
          <Button onClick={() => pending.current?.abort()}>
            {t("buttons.cancel")}
          </Button>
        )}
        {!compact && !native && ready && (!library || !navigator.share) && (
          <Button
            aria-haspopup="menu"
            aria-expanded={!!downloadMenu}
            onClick={(event) => setDownloadMenu(event.currentTarget)}
          >
            {t("buttons.export")}
          </Button>
        )}
      </div>
      <Menu
        anchorEl={downloadMenu}
        open={!!downloadMenu}
        onClose={() => setDownloadMenu(null)}
        disablePortal
        slotProps={{ paper: { sx: { maxWidth: "calc(100vw - 32px)" } } }}
      >
        {downloads.map((file) => (
          <MenuItem
            key={file.name}
            component="a"
            href={file.url}
            download={file.name}
            sx={{ whiteSpace: "normal", overflowWrap: "anywhere" }}
            onClick={() => setDownloadMenu(null)}
          >
            {file.name}
          </MenuItem>
        ))}
      </Menu>
      <TransientMessage message={error} role="alert" />
      {!!urls.length && (
        <MaterialPanel
          centered
          role="dialog"
          aria-label={t("fcboard.qr_share")}
          className="fc-recording-share fc-surface"
          onDismiss={closeShare}
        >
          <header>
            <strong>{t("fcboard.qr_share")}</strong>
            <Button onClick={closeShare}>{t("buttons.close")}</Button>
          </header>
          <div className="fc-recording-share-links">
            {urls.map((url) => (
              <div key={url}>
                <QRCode value={url} />
                <a href={url} target="_blank" rel="noreferrer">
                  {url}
                </a>
              </div>
            ))}
          </div>
        </MaterialPanel>
      )}
    </>
  );
};
