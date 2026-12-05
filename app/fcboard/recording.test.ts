import {
  BoardRecorder,
  loadRecordings,
  saveRecordings,
  timestamp,
} from "./recording";

describe("recording lifecycle", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  it("saves and reloads playable blobs and timestamped transcripts", async () => {
    await saveRecordings([
      {
        id: "lesson",
        created: 1,
        duration: 80,
        mode: "audio",
        blob: new Blob(["audio"], { type: "audio/webm" }),
        transcript: [{ time: 31, text: "知识点" }],
        summary: "总结",
      },
    ]);
    const loaded = await loadRecordings();
    expect(loaded[0].transcript[0]).toEqual({ time: 31, text: "知识点" });
    expect(loaded[0].blob.size).toBe(5);
    expect(timestamp(80)).toBe("01:20");
    await saveRecordings([]);
  });
  it("reports denied permissions without leaving a recording active", async () => {
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn().mockRejectedValue(new Error("permission denied")),
      },
    });
    vi.stubGlobal("MediaRecorder", class {});
    const recorder = new BoardRecorder();
    await expect(recorder.start("audio", vi.fn())).rejects.toThrow(
      "permission denied",
    );
    recorder.dispose();
  });
  it("releases every media track after stop and preserves recorded data", async () => {
    const stop = vi.fn();
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi
          .fn()
          .mockResolvedValue({ getTracks: () => [{ stop }] }),
      },
    });
    class FakeRecorder {
      static isTypeSupported() {
        return true;
      }
      mimeType = "audio/webm";
      state = "inactive";
      ondataavailable?: (event: { data: Blob }) => void;
      onstop?: () => void;
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob(["audio"]) });
        this.onstop?.();
      }
    }
    vi.stubGlobal("MediaRecorder", FakeRecorder);
    const recorder = new BoardRecorder();
    const ended = vi.fn();
    await recorder.start("audio", ended);
    const result = await recorder.stop();
    expect(result.blob.size).toBe(5);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(ended).toHaveBeenCalledTimes(1);
  });
  it("clones an active assistant microphone and stops only the recording's track", async () => {
    const originalStop = vi.fn();
    const cloneStop = vi.fn();
    const clone = vi.fn(() => ({ stop: cloneStop }));
    const microphone = {
      getAudioTracks: () => [{ clone, stop: originalStop }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn();
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    vi.stubGlobal(
      "MediaStream",
      class {
        constructor(private tracks: MediaStreamTrack[]) {}
        getTracks() {
          return this.tracks;
        }
      },
    );
    vi.stubGlobal(
      "MediaRecorder",
      class {
        static isTypeSupported() {
          return true;
        }
        mimeType = "audio/webm";
        state = "inactive";
        ondataavailable?: (event: { data: Blob }) => void;
        onstop?: () => void;
        start() {
          this.state = "recording";
        }
        stop() {
          this.state = "inactive";
          this.ondataavailable?.({ data: new Blob(["recorded"]) });
          this.onstop?.();
        }
      },
    );
    const recorder = new BoardRecorder();
    await recorder.start("audio", vi.fn(), microphone);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(clone).toHaveBeenCalledTimes(1);
    const result = await recorder.stop();
    expect(result.blob.size).toBe(8);
    expect(originalStop).not.toHaveBeenCalled();
    expect(cloneStop).toHaveBeenCalledTimes(1);
  });
  it.each([false, true])(
    "preserves one media session and excludes paused time (stop while paused: %s)",
    async (stopWhilePaused) => {
      let now = 0;
      vi.spyOn(Date, "now").mockImplementation(() => now);
      const release = vi.fn();
      vi.stubGlobal("navigator", {
        mediaDevices: {
          getUserMedia: vi
            .fn()
            .mockResolvedValue({ getTracks: () => [{ stop: release }] }),
        },
      });
      const instances: FakeRecorder[] = [];
      class FakeRecorder {
        static isTypeSupported() {
          return true;
        }
        state = "inactive";
        mimeType = "audio/webm";
        ondataavailable?: (event: { data: Blob }) => void;
        onstop?: () => void;
        constructor() {
          instances.push(this);
        }
        start() {
          this.state = "recording";
        }
        pause() {
          this.state = "paused";
        }
        resume() {
          this.state = "recording";
        }
        stop() {
          this.state = "inactive";
          this.ondataavailable?.({
            data: new Blob(["one continuous recording"]),
          });
          this.onstop?.();
        }
      }
      vi.stubGlobal("MediaRecorder", FakeRecorder);
      const recorder = new BoardRecorder();
      const ended = vi.fn();
      await recorder.start("audio", ended);
      now = 2000;
      recorder.pause();
      expect(instances[0].state).toBe("paused");
      expect(release).not.toHaveBeenCalled();
      now = 12000;
      if (!stopWhilePaused) {
        recorder.resume();
        expect(instances[0].state).toBe("recording");
      }
      now = 15000;
      const result = await recorder.stop();
      expect(result.duration).toBe(stopWhilePaused ? 2 : 5);
      expect(result.blob.size).toBe(24);
      expect(instances).toHaveLength(1);
      expect(release).toHaveBeenCalledTimes(1);
      expect(ended).toHaveBeenCalledTimes(1);
    },
  );
  it("requests a fresh microphone instead of cloning an ended assistant track", async () => {
    const clone = vi.fn();
    const freshStop = vi.fn();
    const freshTrack = { readyState: "live", stop: freshStop };
    const fresh = {
      getTracks: () => [freshTrack],
      getAudioTracks: () => [freshTrack],
    };
    const getUserMedia = vi.fn().mockResolvedValue(fresh);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    vi.stubGlobal(
      "MediaRecorder",
      class {
        static isTypeSupported() {
          return true;
        }
        mimeType = "audio/webm";
        state = "inactive";
        ondataavailable?: (event: { data: Blob }) => void;
        onstop?: () => void;
        start() {
          this.state = "recording";
        }
        stop() {
          this.state = "inactive";
          this.ondataavailable?.({ data: new Blob(["fresh audio"]) });
          this.onstop?.();
        }
      },
    );
    const recorder = new BoardRecorder();
    await recorder.start("audio", vi.fn(), {
      getAudioTracks: () => [{ readyState: "ended", clone }],
    } as unknown as MediaStream);
    expect(clone).not.toHaveBeenCalled();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect((await recorder.stop()).blob.size).toBe(11);
    expect(freshStop).toHaveBeenCalledTimes(1);
  });

  it("refuses a captured stream without an audio track instead of reporting recording success", async () => {
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi
          .fn()
          .mockResolvedValue({ getTracks: () => [], getAudioTracks: () => [] }),
      },
    });
    vi.stubGlobal("MediaRecorder", class {});
    const recorder = new BoardRecorder();
    await expect(recorder.start("audio", vi.fn())).rejects.toThrow();
    recorder.dispose();
  });

  it("releases the microphone and reports failure if the recorder never completes saving", async () => {
    vi.useFakeTimers();
    const stop = vi.fn();
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi
          .fn()
          .mockResolvedValue({ getTracks: () => [{ stop }] }),
      },
    });
    vi.stubGlobal(
      "MediaRecorder",
      class {
        static isTypeSupported() {
          return true;
        }
        mimeType = "audio/webm";
        state = "inactive";
        start() {
          this.state = "recording";
        }
        stop() {
          this.state = "inactive";
        }
      },
    );
    const recorder = new BoardRecorder();
    await recorder.start("audio", vi.fn());
    const stopped = expect(recorder.stop()).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(30000);
    await stopped;
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
