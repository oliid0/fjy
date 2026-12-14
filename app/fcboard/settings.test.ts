const modelDefaults = vi.hoisted(() => vi.fn());
vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => "android" },
}));
vi.mock("./native", () => ({ Classroom: { modelDefaults } }));

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  modelDefaults.mockReset();
  vi.resetModules();
});

it.each([
  { local: false, constrained: true, mode: "cloud" },
  { local: false, constrained: false, mode: "cloud" },
  { local: true, constrained: false, mode: "local" },
])(
  "shares the initial $mode speech and language choice (constrained=$constrained)",
  async ({ local, constrained, mode }) => {
    modelDefaults.mockResolvedValue({ local, constrained });
    const settings = await import("./settings");
    await Promise.all([
      settings.loadAndroidModelDefaults(),
      settings.loadAndroidModelDefaults(),
    ]);
    await settings.loadAndroidModelDefaults();
    expect(modelDefaults).toHaveBeenCalledTimes(1);
    expect(settings.currentSettings()).toMatchObject({
      speech: mode,
      transcription: mode,
      translationProvider: mode,
      mathRecognition: "local",
    });
    expect(settings.inkAssistCanStart("language")).toBe(local);
    expect(settings.inkAssistCanStart("calculation")).toBe(true);
    expect(settings.inkAssistCanStart("function")).toBe(true);
    settings.saveSettings(
      { ...settings.currentSettings(), apiKey: "configured" },
      false,
    );
    expect(settings.inkAssistCanStart("language")).toBe(true);
  },
);
