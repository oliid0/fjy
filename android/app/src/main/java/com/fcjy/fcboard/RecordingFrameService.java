package com.fcjy.fcboard;

import android.app.Service;
import android.content.Intent;
import android.os.IBinder;
import android.os.Process;
import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** A short-lived binding shares the media process with recording and projection. */
public final class RecordingFrameService extends Service {
    private final ExecutorService decoder = Executors.newSingleThreadExecutor(task -> new Thread(() -> {
        Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND);
        task.run();
    }, "recording-frame"));

    private final IRecordingFrame.Stub worker = new IRecordingFrame.Stub() {
        @Override public String jpeg(String path, long timeMs, int maxSide) {
            try {
                return decoder.submit(() -> RecordingFrames.jpeg(new File(path), timeMs, maxSide)).get();
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("Recording frame request interrupted");
            } catch (Exception error) {
                throw new IllegalStateException("Unable to extract the recording frame");
            }
        }
    };

    @Override public IBinder onBind(Intent intent) { return worker; }

    @Override public void onDestroy() {
        decoder.shutdown();
        super.onDestroy();
    }
}
