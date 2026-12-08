package com.fcjy.fcboard;

import android.app.Application;
import androidx.annotation.NonNull;
import androidx.work.Configuration;
import com.airplay.castplus.CastPlusSupport;

public final class FcboardApplication extends Application implements Configuration.Provider {
    @NonNull @Override public Configuration getWorkManagerConfiguration() {
        return new Configuration.Builder().build();
    }
    private boolean emojiRequested;
    synchronized void loadEmoji() {
        if (emojiRequested) return;
        emojiRequested = true;
        java.util.concurrent.Executor background = task -> new Thread(() -> {
            android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
            task.run();
        }, "fcboard-emoji").start();
        background.execute(() -> {
            try {
                androidx.emoji2.text.FontRequestEmojiCompatConfig config =
                    androidx.emoji2.text.DefaultEmojiCompatConfig.create(this);
                if (config == null) return;
                config.setLoadingExecutor(background);
                config.setMetadataLoadStrategy(androidx.emoji2.text.EmojiCompat.LOAD_STRATEGY_MANUAL);
                androidx.emoji2.text.EmojiCompat.init(config).load();
            } catch (RuntimeException unavailable) {
                android.util.Log.w("FcboardStartup", "Optional system emoji font unavailable", unavailable);
            }
        });
    }
    private BilingualSpeech.Model speechModel;
    synchronized BilingualSpeech.Model speechModel() {
        if (speechModel == null) speechModel = new BilingualSpeech.Model(this);
        return speechModel;
    }
    private BoardInputClient boardInput;
    BoardInputClient boardInput() {
        if (boardInput == null) boardInput = new BoardInputClient(this);
        return boardInput;
    }
    static boolean constrainedDevice(android.content.Context context) {
        android.app.ActivityManager manager = context.getSystemService(android.app.ActivityManager.class);
        if (manager == null || manager.isLowRamDevice()) return true;
        android.app.ActivityManager.MemoryInfo memory = new android.app.ActivityManager.MemoryInfo();
        manager.getMemoryInfo(memory);
        return memory.totalMem <= 4L * 1024 * 1024 * 1024;
    }
    static boolean lowModelMemory(android.content.Context context) {
        android.app.ActivityManager manager = context.getSystemService(android.app.ActivityManager.class);
        if (manager == null) return false;
        android.app.ActivityManager.MemoryInfo memory = new android.app.ActivityManager.MemoryInfo();
        manager.getMemoryInfo(memory);
        return memory.lowMemory || memory.totalMem > 0 && memory.availMem <= memory.totalMem / 5;
    }
    private static boolean computeMlKitReady;
    static synchronized void initializeComputeMlKit(android.content.Context context) {
        if (computeMlKitReady) return;
        android.content.Context app = context.getApplicationContext();
        androidx.work.WorkManager.getInstance(app);
        com.google.mlkit.common.MlKit.initialize(app);
        computeMlKitReady = true;
    }
    @Override public void onCreate() {
        super.onCreate();
        if (android.os.Build.VERSION.SDK_INT >= 28) {
            String process = Application.getProcessName();
            if (process.endsWith(":web_sandbox") || process.endsWith(":media_engine")) {
                android.webkit.WebView.setDataDirectorySuffix(process.substring(process.lastIndexOf(':') + 1));
            }
        }
        // CastPlusSupport only initializes the adapter in Huawei's nearby process.
        CastPlusSupport.initialize(this);
    }
}
