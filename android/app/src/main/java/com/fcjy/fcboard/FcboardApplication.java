package com.fcjy.fcboard;

import android.app.Application;
import androidx.annotation.NonNull;
import androidx.work.Configuration;
import com.airplay.castplus.CastPlusSupport;

public final class FcboardApplication extends Application implements Configuration.Provider {
    @NonNull @Override public Configuration getWorkManagerConfiguration() {
        return new Configuration.Builder().build();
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
        return BoardPerformance.lowMemory(memory.totalMem, memory.availMem, memory.lowMemory);
    }
    private static boolean computeMlKitReady;
    static synchronized void initializeComputeMlKit(android.content.Context context) {
        if (computeMlKitReady) return;
        android.content.Context app = context.getApplicationContext();
        androidx.work.WorkManager.getInstance(app);
        com.google.mlkit.common.MlKit.initialize(app);
        computeMlKitReady = true;
    }
    // Load the provider while Android constructs the activity and registers its
    // plugins. Keep WebView UI work on the normal activity initialization path.
    private boolean webPreparationStarted;
    void prepareBoardWebView() {
        if (webPreparationStarted) return;
        webPreparationStarted = true;
        java.util.concurrent.Executor loader = task -> new Thread(() -> {
            try {
                task.run();
            } catch (RuntimeException | LinkageError unavailable) {
                android.util.Log.w("FcboardStartup", "WebView provider preload unavailable", unavailable);
            }
        }, "board-web-provider").start();
        try {
            androidx.webkit.WebViewStartUpConfig config = new androidx.webkit.WebViewStartUpConfig.Builder(loader)
                .setShouldRunUiThreadStartUpTasks(false).build();
            androidx.webkit.WebViewCompat.startUpWebView(this, config,
                new androidx.webkit.WebViewOutcomeReceiver<androidx.webkit.WebViewStartUpResult,
                        androidx.webkit.WebViewStartupException>() {
                    @Override public void onResult(androidx.webkit.WebViewStartUpResult result) {
                        android.util.Log.i("FcboardStartup", "web.provider-prepared");
                    }
                    @Override public void onError(androidx.webkit.WebViewStartupException error) {
                        android.util.Log.w("FcboardStartup", "WebView provider preload failed", error);
                    }
                });
        } catch (RuntimeException | LinkageError unavailable) {
            android.util.Log.w("FcboardStartup", "WebView provider preload unsupported", unavailable);
        }
    }

    @Override public void onCreate() {
        super.onCreate();
        if (android.os.Build.VERSION.SDK_INT >= 28) {
            String process = Application.getProcessName();
            if (process.endsWith(":web_sandbox") || process.endsWith(":media_engine")) {
                android.webkit.WebView.setDataDirectorySuffix(process.substring(process.lastIndexOf(':') + 1));
            }
        }
        if (android.os.Build.VERSION.SDK_INT >= 28 && getPackageName().equals(Application.getProcessName())) {
            prepareBoardWebView();
        }
        // CastPlusSupport only initializes the adapter in Huawei's nearby process.
        CastPlusSupport.initialize(this);
    }
}
