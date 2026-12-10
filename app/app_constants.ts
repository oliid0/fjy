// time constants (ms)
export const SAVE_TO_LOCAL_STORAGE_TIMEOUT = 300;
export const SYNC_BROWSER_TABS_TIMEOUT = 50;

export const STORAGE_KEYS = {
  LOCAL_STORAGE_ELEMENTS: "fcboard",
  LOCAL_STORAGE_APP_STATE: "fcboard-state",
  LOCAL_STORAGE_THEME: "fcboard-theme",
  LOCAL_STORAGE_DEBUG: "fcboard-debug",
  VERSION_DATA_STATE: "version-dataState",
  VERSION_FILES: "version-files",

  IDB_LIBRARY: "fcboard-library",
  IDB_TTD_CHATS: "fcboard-ttd-chats",

  // do not use apart from migrations
  __LEGACY_LOCAL_STORAGE_LIBRARY: "fcboard-library",
} as const;
