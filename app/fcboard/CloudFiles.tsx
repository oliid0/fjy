import { Capacitor } from "@capacitor/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { t, useI18n } from "@fcboard/fcboard/i18n";

import { QRCode } from "../share/QRCode";

import { classroomCommands, executeBoardCommand } from "./commands";
import { MaterialPanel } from "./MaterialPanel";
import { boardDrive, boardFileContent } from "./boardFile";

import type { DriveItem, DriveProvider, DriveStatus } from "./boardFile";
import type { BoardPages } from "./boardExport";

const providers = {
  baidu: "fcboard.drive.baidu",
  google: "fcboard.drive.google",
  onedrive: "fcboard.drive.onedrive",
} as const;
const pause = (seconds: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, seconds * 1000);
    signal.addEventListener("abort", cancel, { once: true });
  });

const driveMessage = (error: unknown) => {
  const code = error instanceof Error ? error.message : String(error);
  switch (code) {
    case "DRIVE_LOGIN_REQUIRED":
    case "DRIVE_LOGIN_EXPIRED":
      return t("fcboard.drive.expired");
    case "DRIVE_LOGIN_DENIED":
      return t("fcboard.drive.denied");
    case "DRIVE_BROWSER_UNAVAILABLE":
      return t("fcboard.drive.browser_unavailable");
    case "DRIVE_INVALID_FILE":
      return t("fcboard.drive.invalid_file");
    case "DRIVE_INVALID_NAME":
      return t("fcboard.drive.invalid_name");
    default:
      return t("fcboard.drive.failed", { detail: code });
  }
};

export const CloudDrive = () => {
  useI18n();
  const [open, setOpen] = useState(false);
  const [accounts, setAccounts] = useState<DriveStatus>();
  const [provider, setProvider] = useState<DriveProvider>();
  const [folders, setFolders] = useState<DriveItem[]>([]);
  const [entries, setEntries] = useState<DriveItem[]>();
  const [cursor, setCursor] = useState("");
  const [challenge, setChallenge] = useState<{ url: string; code: string }>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const operation = useRef<AbortController | undefined>(undefined);
  const android = Capacitor.getPlatform() === "android";
  const stop = useCallback(() => {
    operation.current?.abort();
    operation.current = undefined;
    setBusy(false);
    setChallenge(undefined);
  }, []);
  const close = () => {
    stop();
    setOpen(false);
  };
  const run = useCallback(
    (
      task: (signal: AbortSignal) => Promise<void>,
      selected?: DriveProvider,
    ) => {
      stop();
      const controller = new AbortController();
      const { signal } = controller;
      operation.current = controller;
      setBusy(true);
      setSaved(false);
      setError("");
      void task(signal)
        .catch((failure) => {
          if (!signal.aborted) {
            if (selected && failure?.message === "DRIVE_LOGIN_REQUIRED") {
              setAccounts(
                (current) =>
                  current && {
                    ...current,
                    [selected]: { ...current[selected], connected: false },
                  },
              );
              setEntries(undefined);
            }
            setError(driveMessage(failure));
          }
        })
        .finally(() => {
          if (operation.current === controller) {
            operation.current = undefined;
            setBusy(false);
            setChallenge(undefined);
          }
        });
    },
    [stop],
  );
  const readFolder = async (
    selected: DriveProvider,
    path: DriveItem[],
    next: string,
    signal: AbortSignal,
  ) => {
    const result = await boardDrive.list(
      selected,
      path.at(-1)?.id || "",
      next,
      signal,
    );
    signal.throwIfAborted();
    setFolders(path);
    setCursor(result.next || "");
    setEntries((current) => {
      const files =
        next && current ? [...current, ...result.entries] : result.entries;
      return [...new Map(files.map((entry) => [entry.id, entry])).values()];
    });
  };
  const loadAccounts = useCallback(
    () =>
      run(async (signal) => {
        const status = await boardDrive.status(signal);
        signal.throwIfAborted();
        setAccounts(status);
      }),
    [run],
  );

  useEffect(() => {
    const unregister = classroomCommands.register(
      "files.cloud",
      "Open attached personal cloud drives to import or save editable whiteboard files.",
      () => {
        setOpen(true);
        setError("");
        setSaved(false);
        setProvider(undefined);
        setFolders([]);
        setEntries(undefined);
        setName("");
        if (android) {
          loadAccounts();
        }
      },
    );
    return () => {
      operation.current?.abort();
      operation.current = undefined;
      unregister();
    };
  }, [android, loadAccounts]);

  if (!open) {
    return null;
  }
  const account = provider && accounts?.[provider];
  return (
    <MaterialPanel
      centered
      onDismiss={close}
      role="dialog"
      aria-label={t("fcboard.cloud_files")}
      className="fc-network-panel fc-cloud-drive fc-surface"
    >
      <header>
        <strong>{t("fcboard.cloud_files")}</strong>
        <button type="button" onClick={close}>
          {t("buttons.close")}
        </button>
      </header>
      <div className="fc-network-actions">
        {android &&
          (Object.keys(providers) as DriveProvider[]).map((selected) => (
            <button
              type="button"
              key={selected}
              aria-pressed={provider === selected}
              onClick={() => {
                stop();
                setError("");
                setSaved(false);
                setEntries(undefined);
                setFolders([]);
                setCursor("");
                setProvider(selected);
                if (accounts?.[selected].connected) {
                  run(
                    (signal) => readFolder(selected, [], "", signal),
                    selected,
                  );
                }
              }}
            >
              {t(providers[selected])}
            </button>
          ))}
        <button type="button" onClick={closeAndOpenFiles}>
          {t("fcboard.drive.system_files")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            run(async (signal) => {
              const result = (await executeBoardCommand(
                { name: "board.export" },
                signal,
              )) as { saved: boolean };
              signal.throwIfAborted();
              setSaved(result.saved);
            })
          }
        >
          {t("fcboard.drive.system_save")}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {busy && !challenge && <p role="status">{t("fcboard.drive.loading")}</p>}
      {saved && <p role="status">{t("fcboard.drive.saved")}</p>}
      {android && !accounts && !busy && (
        <button type="button" onClick={loadAccounts}>
          {t("fcboard.drive.retry")}
        </button>
      )}
      {provider && account && !account.available && (
        <p>{t("fcboard.drive.unavailable")}</p>
      )}
      {provider && account?.available && !account.connected && !challenge && (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            run(async (signal) => {
              const attempt = await boardDrive.login(provider, signal);
              signal.throwIfAborted();
              setChallenge(attempt);
              let wait = attempt.pollAfter;
              while (true) {
                await pause(wait, signal);
                const result = await boardDrive.poll(provider, signal);
                signal.throwIfAborted();
                if (result.connected) {
                  break;
                }
                wait = result.pollAfter!;
              }
              setChallenge(undefined);
              setAccounts(
                (current) =>
                  current && {
                    ...current,
                    [provider]: { ...current[provider], connected: true },
                  },
              );
              await readFolder(provider, [], "", signal);
            }, provider)
          }
        >
          {t("fcboard.drive.sign_in")}
        </button>
      )}
      {provider && challenge && (
        <>
          <p>{t("fcboard.drive.authorize")}</p>
          <output className="fc-pair-pin">{challenge.code}</output>
          <QRCode value={challenge.url} />
          <div className="fc-network-actions">
            <button
              type="button"
              onClick={() => {
                const signal = operation.current?.signal;
                if (signal) {
                  void boardDrive.verify(provider, signal).catch((failure) => {
                    if (!signal.aborted) {
                      setError(driveMessage(failure));
                    }
                  });
                }
              }}
            >
              {t("fcboard.drive.open_browser")}
            </button>
            <button type="button" onClick={stop}>
              {t("buttons.cancel")}
            </button>
          </div>
        </>
      )}
      {provider && account?.connected && (
        <>
          <div className="fc-network-actions">
            {!!folders.length && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  run(
                    (signal) =>
                      readFolder(provider, folders.slice(0, -1), "", signal),
                    provider,
                  )
                }
              >
                {t("fcboard.drive.parent")}
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                run(
                  (signal) => readFolder(provider, folders, "", signal),
                  provider,
                )
              }
            >
              {t("fcboard.drive.refresh")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                run(async (signal) => {
                  await boardDrive.logout(provider, signal);
                  signal.throwIfAborted();
                  setAccounts(await boardDrive.status(signal));
                  setFolders([]);
                  setEntries(undefined);
                }, provider)
              }
            >
              {t("fcboard.drive.sign_out")}
            </button>
          </div>
          {folders.length > 0 && (
            <p>{folders.map((folder) => folder.name).join(" / ")}</p>
          )}
          {entries && entries.length === 0 && !cursor && (
            <p>{t("fcboard.drive.empty")}</p>
          )}
          {!!entries?.length && (
            <ul>
              {entries.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      run(async (signal) => {
                        if (item.folder) {
                          await readFolder(
                            provider,
                            [...folders, item],
                            "",
                            signal,
                          );
                          return;
                        }
                        const file = await boardDrive.download(
                          provider,
                          item,
                          signal,
                        );
                        signal.throwIfAborted();
                        await executeBoardCommand(
                          { name: "board.open", args: { file } },
                          signal,
                        );
                        if (!signal.aborted) {
                          close();
                        }
                      }, provider)
                    }
                  >
                    {item.folder ? `${item.name} /` : item.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {cursor && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                run(
                  (signal) => readFolder(provider, folders, cursor, signal),
                  provider,
                )
              }
            >
              {t("fcboard.drive.more")}
            </button>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              run(async (signal) => {
                const workspace = (await executeBoardCommand(
                  { name: "board.pages" },
                  signal,
                )) as BoardPages;
                const title =
                  name.trim() ||
                  workspace.boards.find(
                    (board) => board.id === workspace.active,
                  )?.name ||
                  "Fcboard";
                const original = title.replace(/\.bzd$/i, "");
                const filename = `${
                  original
                    .replace(/[\\/:*?"<>|]/g, "_")
                    .trim()
                    .replace(/\.+$/, "")
                    .slice(0, 150) || "Fcboard"
                }.bzd`;
                const content = await boardFileContent(
                  workspace.boards,
                  signal,
                  workspace.active,
                );
                await boardDrive.upload(
                  provider,
                  folders.at(-1)?.id || "",
                  filename,
                  content,
                  signal,
                );
                signal.throwIfAborted();
                setSaved(true);
                await readFolder(provider, folders, "", signal);
              }, provider);
            }}
          >
            <label>
              {t("fcboard.drive.file_name")}
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={150}
                disabled={busy}
              />
            </label>
            <button type="submit" disabled={busy}>
              {t("fcboard.drive.save")}
            </button>
          </form>
        </>
      )}
    </MaterialPanel>
  );

  function closeAndOpenFiles() {
    close();
    void classroomCommands.execute({ name: "files.pick" }).catch(() => {});
  }
};
