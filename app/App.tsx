import {
  Fcboard,
  TTDDialogTrigger,
  CaptureUpdateAction,
  FcboardAPIProvider,
  useFcboardAPI,
} from "@fcboard/fcboard";
import { TeachingToolVisibility } from "@fcboard/fcboard/toolbarPreferences";
import { trackEvent } from "@fcboard/fcboard/analytics";
import {
  CommandPalette,
  DEFAULT_CATEGORIES,
} from "@fcboard/fcboard/components/CommandPalette/CommandPalette";
import { ErrorDialog } from "@fcboard/fcboard/components/ErrorDialog";
import { OverwriteConfirmDialog } from "@fcboard/fcboard/components/OverwriteConfirm/OverwriteConfirm";
import { openConfirmModal } from "@fcboard/fcboard/components/OverwriteConfirm/OverwriteConfirmState";
import Trans from "@fcboard/fcboard/components/Trans";
import {
  EVENT,
  THEME,
  VERSION_TIMEOUT,
  debounce,
  getVersion,
  getFrame,
  isTestEnv,
  preventUnload,
  resolvablePromise,
  isDevEnv,
} from "@fcboard/common";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { loadFromBlob } from "@fcboard/fcboard/data/blob";
import { t } from "@fcboard/fcboard/i18n";

import { usersIcon, share } from "@fcboard/fcboard/components/icons";
import { isElementLink } from "@fcboard/element";
import {
  restoreAppState,
  restoreElements,
} from "@fcboard/fcboard/data/restore";
import { newElementWith } from "@fcboard/element";
import { isInitializedImageElement } from "@fcboard/element";
import clsx from "clsx";
import {
  parseLibraryTokensFromUrl,
  useHandleLibrary,
} from "@fcboard/fcboard/data/library";

import {
  DocumentRendererContext,
  MediaRendererContext,
  TimerRendererContext,
} from "@fcboard/fcboard/components/InteractiveResourceFrame";

import type {
  FileId,
  NonDeletedFcboardElement,
  OrderedFcboardElement,
} from "@fcboard/element/types";
import type {
  AppState,
  BinaryFiles,
  FcboardInitialDataState,
  UIAppState,
  FcboardProps,
} from "@fcboard/fcboard/types";

import { TimerObject } from "./fcboard/ToolTimer";
import { MediaObject } from "./fcboard/MediaObject";
import { DocumentObject } from "./fcboard/DocumentObject";
import { nativeImagePicker } from "./fcboard/boardFile";

import CustomStats from "./CustomStats";
import { classroomCommands } from "./fcboard/commands";
import {
  inkAssistCanStart,
  loadAndroidModelDefaults,
  SETTINGS_CHANGED,
  teachingToolVisibility,
} from "./fcboard/settings";
import { Provider, useAtomValue, appJotaiStore } from "./app-jotai";
import { STORAGE_KEYS, SYNC_BROWSER_TABS_TIMEOUT } from "./app_constants";
import { AppFooter } from "./components/AppFooter";
import { AppMainMenu } from "./components/AppMainMenu";
import { AppWelcomeScreen } from "./components/AppWelcomeScreen";
import { TopErrorBoundary } from "./components/TopErrorBoundary";

import { updateStaleImageStatuses } from "./data/FileManager";
import { FileStatusStore } from "./data/fileStatusStore";
import { importFromLocalStorage } from "./data/localStorage";
import {
  LibraryIndexedDBAdapter,
  LibraryLocalStorageMigrationAdapter,
  LocalData,
  localStorageQuotaExceededAtom,
} from "./data/LocalData";
import { isBrowserStorageStateNewer } from "./data/tabSync";
import { useHandleAppTheme } from "./useHandleAppTheme";
import {
  useAppLangCode,
  getLanguagePreference,
} from "./app-language/language-state";
import DebugCanvas, {
  debugRenderer,
  isVisualDebuggerEnabled,
  loadSavedDebugState,
} from "./components/DebugCanvas";
import { AIComponents } from "./components/AI";

import "./index.scss";

import { Classroom as ClassroomControls } from "./fcboard/Classroom";
import { useDeviceInkProfile } from "./fcboard/ink";

window.EXCALIDRAW_THROTTLE_RENDER = true;

declare global {
  interface BeforeInstallPromptEventChoiceResult {
    outcome: "accepted" | "dismissed";
  }

  interface BeforeInstallPromptEvent extends Event {
    prompt(): Promise<void>;
    userChoice: Promise<BeforeInstallPromptEventChoiceResult>;
  }

  interface WindowEventMap {
    beforeinstallprompt: BeforeInstallPromptEvent;
  }
}

let pwaEvent: BeforeInstallPromptEvent | null = null;

// Adding a listener outside of the component as it may (?) need to be
// subscribed early to catch the event.
//
// Also note that it will fire only if certain heuristics are met (user has
// used the app for some time, etc.)
window.addEventListener(
  "beforeinstallprompt",
  (event: BeforeInstallPromptEvent) => {
    // prevent Chrome <= 67 from automatically showing the prompt
    event.preventDefault();
    // cache for later use
    pwaEvent = event;
  },
);

let isSelfEmbedding = false;

if (window.self !== window.top) {
  try {
    const parentUrl = new URL(document.referrer);
    const currentUrl = new URL(window.location.href);
    if (parentUrl.origin === currentUrl.origin) {
      isSelfEmbedding = true;
    }
  } catch (error) {
    // ignore
  }
}

const shareableLinkConfirmDialog = {
  title: t("overwriteConfirm.modal.shareableLink.title"),
  description: (
    <Trans
      i18nKey="overwriteConfirm.modal.shareableLink.description"
      bold={(text) => <strong>{text}</strong>}
      br={() => <br />}
    />
  ),
  actionLabel: t("overwriteConfirm.modal.shareableLink.button"),
  color: "danger",
} as const;

const externalSceneUrl = () => /^#url=(.+)$/.exec(window.location.hash)?.[1];

const openSceneFromUrl = async (url: string, hasElements: () => boolean) => {
  const location = new URL(window.location.href);
  if (externalSceneUrl() === url) {
    location.hash = "";
    window.history.replaceState({}, "", location);
  }
  const response = await fetch(decodeURIComponent(url));
  if (!response.ok) {
    throw new Error(t("alerts.invalidSceneUrl"));
  }
  const scene = await loadFromBlob(await response.blob(), null, null);
  return !hasElements() || (await openConfirmModal(shareableLinkConfirmDialog))
    ? scene
    : null;
};

const Classroom = memo(ClassroomControls);

const FcboardWrapper = () => {
  const inkProfile = useDeviceInkProfile();
  const excalidrawAPI = useFcboardAPI();
  const { languagePen } = useContext(TeachingToolVisibility);
  useEffect(() => {
    if (languagePen || !excalidrawAPI) {
      return;
    }
    let active = true;
    let unsubscribe: (() => void) | undefined;
    void loadAndroidModelDefaults().then(() => {
      if (!active || teachingToolVisibility().languagePen) {
        return;
      }
      unsubscribe = excalidrawAPI.onStateChange({
        predicate: (state) => state.currentItemInkAssist === "language",
        callback: ({ currentItemInkAssist }) => {
          if (active && currentItemInkAssist === "language") {
            excalidrawAPI.updateScene({
              appState: { currentItemInkAssist: undefined },
              captureUpdate: CaptureUpdateAction.NEVER,
            });
          }
        },
      });
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [excalidrawAPI, languagePen]);

  const [errorMessage, setErrorMessage] = useState("");
  const { editorTheme, setAppTheme } = useHandleAppTheme();

  const [langCode, setLangCode] = useAppLangCode();

  // initial state
  // ---------------------------------------------------------------------------

  const [initialScene] = useState(() => {
    const url = externalSceneUrl();
    return url
      ? { url, data: resolvablePromise<FcboardInitialDataState>() }
      : { url: undefined, data: importFromLocalStorage() };
  });

  const debugCanvasRef = useRef<HTMLCanvasElement>(null);
  const sceneInitialized = useRef(false);

  useEffect(() => {
    trackEvent("load", "frame", getFrame());
    // Delayed so that the app has a time to load the latest SW
    setTimeout(() => {
      trackEvent("load", "version", getVersion());
    }, VERSION_TIMEOUT);
  }, []);

  useHandleLibrary({
    excalidrawAPI,
    adapter: LibraryIndexedDBAdapter,
    // TODO maybe remove this in several months (shipped: 24-03-11)
    migrationAdapter: LibraryLocalStorageMigrationAdapter,
  });

  const [, forceRefresh] = useState(false);

  useEffect(() => {
    if (isDevEnv()) {
      const debugState = loadSavedDebugState();

      if (debugState.enabled && !window.visualDebug) {
        window.visualDebug = {
          data: [],
        };
      } else {
        delete window.visualDebug;
      }
      forceRefresh((prev) => !prev);
    }
  }, [excalidrawAPI]);

  // ---------------------------------------------------------------------------
  // Hoisted loadImages
  // ---------------------------------------------------------------------------
  const loadImages = useCallback(
    (scene: FcboardInitialDataState, isInitialLoad = false) => {
      if (!excalidrawAPI) {
        return;
      }
      const fileIds = (scene.elements || []).flatMap((element) =>
        isInitializedImageElement(element) ? [element.fileId] : [],
      );
      const missing = fileIds.filter((id) => !scene.files?.[id]);
      if (missing.length) {
        void LocalData.fileStorage
          .getFiles(missing)
          .then(({ loadedFiles, erroredFiles }) => {
            if (loadedFiles.length) {
              excalidrawAPI.addFiles(loadedFiles);
            }
            updateStaleImageStatuses({
              excalidrawAPI,
              erroredFiles,
              elements: excalidrawAPI.getSceneElementsIncludingDeleted(),
            });
          });
      }
      if (isInitialLoad) {
        void LocalData.fileStorage.clearObsoleteFiles({
          currentFileIds: fileIds,
        });
      }
    },
    [excalidrawAPI],
  );

  useEffect(() => {
    if (!excalidrawAPI) {
      return;
    }

    if (!sceneInitialized.current) {
      sceneInitialized.current = true;
      if (initialScene.url !== undefined) {
        const local = importFromLocalStorage();
        void openSceneFromUrl(initialScene.url, () => !!local.elements.length)
          .catch(() => {
            setErrorMessage(t("alerts.invalidSceneUrl"));
            return null;
          })
          .then((scene) => {
            const data = scene || local;
            loadImages(data, true);
            initialScene.data.resolve(data);
          });
      } else {
        loadImages(initialScene.data, true);
      }
    }

    const onHashChange = async () => {
      const url = externalSceneUrl();
      if (!url || parseLibraryTokensFromUrl()) {
        return;
      }
      try {
        const scene = await openSceneFromUrl(
          url,
          () => !!excalidrawAPI.getSceneElements().length,
        );
        if (scene) {
          if (scene.files) {
            excalidrawAPI.addFiles(Object.values(scene.files));
          }
          excalidrawAPI.updateScene({
            elements: restoreElements(scene.elements, null, {
              repairBindings: true,
            }),
            appState: restoreAppState(scene.appState, null),
            captureUpdate: CaptureUpdateAction.IMMEDIATELY,
          });
          loadImages(scene);
        }
      } catch {
        setErrorMessage(t("alerts.invalidSceneUrl"));
      }
    };

    const syncData = debounce(() => {
      if (isTestEnv()) {
        return;
      }
      if (!document.hidden) {
        // don't sync if local state is newer or identical to browser state
        if (isBrowserStorageStateNewer(STORAGE_KEYS.VERSION_DATA_STATE)) {
          const localDataState = importFromLocalStorage();
          setLangCode(getLanguagePreference());
          excalidrawAPI.updateScene({
            ...localDataState,
            captureUpdate: CaptureUpdateAction.NEVER,
          });
          LibraryIndexedDBAdapter.load().then((data) => {
            if (data) {
              excalidrawAPI.updateLibrary({
                libraryItems: data.libraryItems,
              });
            }
          });
        }

        if (isBrowserStorageStateNewer(STORAGE_KEYS.VERSION_FILES)) {
          const elements = excalidrawAPI.getSceneElementsIncludingDeleted();
          const currFiles = excalidrawAPI.getFiles();
          const fileIds =
            elements?.reduce((acc, element) => {
              if (
                isInitializedImageElement(element) &&
                // only load and update images that aren't already loaded
                !currFiles[element.fileId]
              ) {
                return acc.concat(element.fileId);
              }
              return acc;
            }, [] as FileId[]) || [];
          if (fileIds.length) {
            LocalData.fileStorage
              .getFiles(fileIds)
              .then(({ loadedFiles, erroredFiles }) => {
                if (loadedFiles.length) {
                  excalidrawAPI.addFiles(loadedFiles);
                }
                updateStaleImageStatuses({
                  excalidrawAPI,
                  erroredFiles,
                  elements: excalidrawAPI.getSceneElementsIncludingDeleted(),
                });
              });
          }
        }
      }
    }, SYNC_BROWSER_TABS_TIMEOUT);

    const onUnload = () => {
      LocalData.flushSave();
    };

    const visibilityChange = (event: FocusEvent | Event) => {
      if (event.type === EVENT.BLUR || document.hidden) {
        LocalData.flushSave();
      }
      if (
        event.type === EVENT.VISIBILITY_CHANGE ||
        event.type === EVENT.FOCUS
      ) {
        syncData();
      }
    };

    window.addEventListener(EVENT.HASHCHANGE, onHashChange, false);
    window.addEventListener(EVENT.UNLOAD, onUnload, false);
    window.addEventListener(EVENT.BLUR, visibilityChange, false);
    document.addEventListener(EVENT.VISIBILITY_CHANGE, visibilityChange, false);
    window.addEventListener(EVENT.FOCUS, visibilityChange, false);
    return () => {
      window.removeEventListener(EVENT.HASHCHANGE, onHashChange, false);
      window.removeEventListener(EVENT.UNLOAD, onUnload, false);
      window.removeEventListener(EVENT.BLUR, visibilityChange, false);
      window.removeEventListener(EVENT.FOCUS, visibilityChange, false);
      document.removeEventListener(
        EVENT.VISIBILITY_CHANGE,
        visibilityChange,
        false,
      );
    };
  }, [excalidrawAPI, setLangCode, loadImages, initialScene]);

  useEffect(() => {
    const unloadHandler = (event: BeforeUnloadEvent) => {
      LocalData.flushSave();

      if (
        excalidrawAPI &&
        LocalData.fileStorage.shouldPreventUnload(
          excalidrawAPI.getSceneElements(),
        )
      ) {
        if (import.meta.env.VITE_APP_DISABLE_PREVENT_UNLOAD !== "true") {
          preventUnload(event);
        } else {
          console.warn(
            "preventing unload disabled (VITE_APP_DISABLE_PREVENT_UNLOAD)",
          );
        }
      }
    };
    window.addEventListener(EVENT.BEFORE_UNLOAD, unloadHandler);
    return () => {
      window.removeEventListener(EVENT.BEFORE_UNLOAD, unloadHandler);
    };
  }, [excalidrawAPI]);

  const onChange = (
    elements: readonly OrderedFcboardElement[],
    appState: AppState,
    files: BinaryFiles,
  ) => {
    // this check is redundant, but since this is a hot path, it's best
    // not to evaludate the nested expression every time
    if (!LocalData.isSavePaused()) {
      LocalData.save(elements, appState, files, () => {
        if (excalidrawAPI) {
          let didChange = false;

          const elements = excalidrawAPI
            .getSceneElementsIncludingDeleted()
            .map((element) => {
              if (
                LocalData.fileStorage.shouldUpdateImageElementStatus(element)
              ) {
                const newElement = newElementWith(element, { status: "saved" });
                if (newElement !== element) {
                  didChange = true;
                }
                return newElement;
              }
              return element;
            });

          if (didChange) {
            excalidrawAPI.updateScene({
              elements,
              captureUpdate: CaptureUpdateAction.NEVER,
            });
          }
        }
      });
    }

    // Render the debug scene if the debug canvas is available
    if (debugCanvasRef.current && excalidrawAPI) {
      debugRenderer(
        debugCanvasRef.current,
        appState,
        elements,
        window.devicePixelRatio,
      );
    }
  };

  const renderCustomStats = (
    elements: readonly NonDeletedFcboardElement[],
    appState: UIAppState,
  ) => {
    return (
      <CustomStats
        setToast={(message) => excalidrawAPI!.setToast({ message })}
        appState={appState}
        elements={elements}
      />
    );
  };

  const localStorageQuotaExceeded = useAtomValue(localStorageQuotaExceededAtom);

  const invokeBoardCommand = async (
    command: string,
    args?: Record<string, unknown>,
  ) => {
    try {
      await classroomCommands.execute({
        name: "ui.invoke",
        args: { command, args },
      });
    } catch (failure) {
      setErrorMessage(
        failure instanceof Error ? failure.message : String(failure),
      );
    }
  };

  // ---------------------------------------------------------------------------
  // onExport — intercepts file save to wait for pending image loads
  // ---------------------------------------------------------------------------
  const onExport: Required<FcboardProps>["onExport"] = useCallback(
    async function* () {
      let snapshot = FileStatusStore.getSnapshot();
      const { pending, total } = FileStatusStore.getPendingCount(
        snapshot.value,
      );
      if (pending === 0) {
        return;
      }

      // Yield initial progress
      yield {
        type: "progress",
        progress: (total - pending) / total,
        message: `Loading images (${total - pending}/${total})...`,
      };

      // Wait for all pending images to finish
      while (true) {
        snapshot = await FileStatusStore.pull(snapshot.version);
        const { pending: nowPending, total: nowTotal } =
          FileStatusStore.getPendingCount(snapshot.value);

        yield {
          type: "progress",
          progress: (nowTotal - nowPending) / nowTotal,
          message: `Loading images (${nowTotal - nowPending}/${nowTotal})...`,
        };

        if (nowPending === 0) {
          await new Promise((r) => setTimeout(r, 500));
          yield {
            type: "progress",
            message: `Preparing export...`,
          };
          return;
        }
      }
    },
    [],
  );

  const onInkAssistSelect = useCallback(
    (mode: string) => {
      if (inkAssistCanStart(mode)) {
        return true;
      }
      excalidrawAPI?.setToast({
        message: t("fcboard.enter_the_key_in_the_api_key_field"),
      });
      return false;
    },
    [excalidrawAPI],
  );

  // browsers generally prevent infinite self-embedding, there are
  // cases where it still happens, and while we disallow self-embedding
  // by not whitelisting our own origin, this serves as an additional guard
  if (isSelfEmbedding) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          textAlign: "center",
          height: "100%",
        }}
      >
        <h1>I'm not a pretzel!</h1>
      </div>
    );
  }

  return (
    <div
      style={{ height: "100%" }}
      className={clsx("app", {
        "fc-theme-dark": editorTheme === "dark",
      })}
    >
      <Fcboard
        onClearCanvas={async () => {
          await classroomCommands.execute({ name: "canvas.clear" });
        }}
        onImagePick={nativeImagePicker}
        onChange={onChange}
        onExport={onExport}
        initialData={initialScene.data}
        onObjectDoubleClick={(element) => {
          if (element.customData?.fcLanguage) {
            void classroomCommands
              .execute({ name: "language.card", args: { id: element.id } })
              .catch(() => {});
            return;
          }
          const widget = element.customData?.fcWidget;
          if (widget && ["cube", "cylinder"].includes(widget.kind)) {
            void classroomCommands
              .execute({
                name: "tools.configure",
                args: {
                  id: widget.id,
                  solid: { unfold: widget.params.solid.unfold >= 0.5 ? 0 : 1 },
                },
              })
              .catch((failure) =>
                setErrorMessage(
                  failure instanceof Error ? failure.message : String(failure),
                ),
              );
          }
        }}
        UIOptions={{
          unifiedToolbar: true,
          inkProfile,
          onInkAssistSelect,
          library: false,
          canvasActions: {
            toggleTheme: false,
          },
        }}
        langCode={langCode}
        renderCustomStats={renderCustomStats}
        detectScroll={false}
        handleKeyboardGlobally={true}
        autoFocus={true}
        theme={editorTheme}
        onLinkOpen={(element, event) => {
          if (element.link && isElementLink(element.link)) {
            event.preventDefault();
            excalidrawAPI?.scrollToContent(element.link, { animate: true });
          }
        }}
      >
        <AppMainMenu />
        <AppWelcomeScreen />
        <OverwriteConfirmDialog>
          <OverwriteConfirmDialog.Actions.ExportToImage />
          <OverwriteConfirmDialog.Actions.SaveToDisk />
        </OverwriteConfirmDialog>
        <AppFooter onChange={() => excalidrawAPI?.refresh()} />
        {excalidrawAPI && (
          <Classroom api={excalidrawAPI} inkProfile={inkProfile} />
        )}
        {excalidrawAPI && <AIComponents excalidrawAPI={excalidrawAPI} />}

        <TTDDialogTrigger />
        {localStorageQuotaExceeded && (
          <div className="alert alert--danger">
            {t("alerts.localStorageQuotaExceeded")}
          </div>
        )}
        {errorMessage && (
          <ErrorDialog onClose={() => setErrorMessage("")}>
            {errorMessage}
          </ErrorDialog>
        )}

        <CommandPalette
          customCommandPaletteItems={[
            {
              label: t("labels.liveCollaboration"),
              category: DEFAULT_CATEGORIES.app,
              keywords: [
                "team",
                "multiplayer",
                "share",
                "public",
                "session",
                "invite",
              ],
              icon: usersIcon,
              perform: () =>
                invokeBoardCommand("network.panel", { panel: "collab" }),
            },
            {
              label: t("roomDialog.button_stopSession"),
              category: DEFAULT_CATEGORIES.app,
              predicate: () =>
                !!(
                  classroomCommands.read("network") as
                    | { collaborating?: boolean }
                    | undefined
                )?.collaborating,
              keywords: [
                "stop",
                "session",
                "end",
                "leave",
                "close",
                "exit",
                "collaboration",
              ],
              perform: () => invokeBoardCommand("collaboration.stop"),
            },
            {
              label: t("labels.share"),
              category: DEFAULT_CATEGORIES.app,
              predicate: true,
              icon: share,
              keywords: [
                "link",
                "shareable",
                "readonly",
                "export",
                "publish",
                "snapshot",
                "url",
                "collaborate",
                "invite",
              ],
              perform: () => invokeBoardCommand("board.share"),
            },
            {
              ...CommandPalette.defaultItems.toggleTheme,
              perform: () => {
                setAppTheme(
                  editorTheme === THEME.DARK ? THEME.LIGHT : THEME.DARK,
                );
              },
            },
            {
              label: t("labels.installPWA"),
              category: DEFAULT_CATEGORIES.app,
              predicate: () => !!pwaEvent,
              perform: () => {
                if (pwaEvent) {
                  pwaEvent.prompt();
                  pwaEvent.userChoice.then(() => {
                    // event cannot be reused, but we'll hopefully
                    // grab new one as the event should be fired again
                    pwaEvent = null;
                  });
                }
              },
            },
          ]}
        />
        {isVisualDebuggerEnabled() && excalidrawAPI && (
          <DebugCanvas
            appState={excalidrawAPI.getAppState()}
            scale={window.devicePixelRatio}
            ref={debugCanvasRef}
          />
        )}
      </Fcboard>
    </div>
  );
};

const FcboardApp = () => {
  const [tools, setTools] = useState(teachingToolVisibility);
  useEffect(() => {
    const refresh = () => {
      const next = teachingToolVisibility();
      setTools((previous) =>
        next.languagePen === previous.languagePen &&
        next.voiceCommands === previous.voiceCommands
          ? previous
          : next,
      );
    };
    window.addEventListener(SETTINGS_CHANGED, refresh);
    refresh();
    return () => window.removeEventListener(SETTINGS_CHANGED, refresh);
  }, []);
  return (
    <TopErrorBoundary>
      <Provider store={appJotaiStore}>
        <FcboardAPIProvider>
          <MediaRendererContext.Provider value={MediaObject}>
            <DocumentRendererContext.Provider value={DocumentObject}>
              <TimerRendererContext.Provider value={TimerObject}>
                <TeachingToolVisibility.Provider value={tools}>
                  <FcboardWrapper />
                </TeachingToolVisibility.Provider>
              </TimerRendererContext.Provider>
            </DocumentRendererContext.Provider>
          </MediaRendererContext.Provider>
        </FcboardAPIProvider>
      </Provider>
    </TopErrorBoundary>
  );
};

export default FcboardApp;
