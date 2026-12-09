package com.fcjy.fcboard;

import android.os.Bundle;
import android.view.WindowManager;
import android.view.MotionEvent;
import android.view.KeyEvent;
import com.getcapacitor.BridgeActivity;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.splashscreen.SplashScreenViewProvider;

public class MainActivity extends BridgeActivity {
    final java.util.concurrent.ScheduledExecutorService inkWork =
        java.util.concurrent.Executors.newSingleThreadScheduledExecutor(
            task -> new Thread(() -> {
                android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_DISPLAY);
                task.run();
            }, "native-ink-state"));
    final AppVisualControl visualControl = new AppVisualControl(this);
    private SplashScreenViewProvider launchSplash;
    private boolean startupPending, startupReleased;
    private final Runnable startupVisualTimeout = () -> {
        if (isFinishing() || isDestroyed() || startupReleased) return;
        startup("web.visual-timeout");
        releaseStartup();
    };
    boolean isBoardUsable() { return startupReleased; }

    void boardReady(boolean nativeFrame) {
        if (startupPending || startupReleased) return;
        startupPending = true;
        android.webkit.WebView web = getBridge().getWebView();
        web.postDelayed(startupVisualTimeout, 1200);
        startup(nativeFrame ? "native.input-ready" : "web.fallback-ready");
        // Commit the WebView's transparency and any remaining controls before
        // exposing the already presented board surface.
        web.postVisualStateCallback(0, new android.webkit.WebView.VisualStateCallback() {
            @Override public void onComplete(long requestId) {
                web.postOnAnimation(() -> {
                    if (isFinishing() || isDestroyed() || startupReleased) return;
                    web.removeCallbacks(startupVisualTimeout);
                    releaseStartup();
                });
            }
        });
    }
    private void releaseStartup() {
        if (!startupReleased) {
            startupReleased = true;
            startup("board.usable");
            boardInput().recheckTouchMapping();
            getWindow().getDecorView().postDelayed(() -> {
                if (!isDestroyed()) ((FcboardApplication) getApplication()).loadEmoji();
            }, 1600);
        }
        removeLaunchSplash();
        reportFullyDrawn();
    }
    private void removeLaunchSplash() {
        if (launchSplash != null) {
            launchSplash.remove();
            launchSplash = null;
        }
    }
    static void startup(String phase) {
        android.os.Trace.beginSection("FcboardStartup." + phase);
        android.util.Log.i("FcboardStartup",phase+" processMs="+(android.os.SystemClock.uptimeMillis()-android.os.Process.getStartUptimeMillis()));
        android.os.Trace.endSection();
    }
    private volatile NativeInkPlugin inkInput;
    BoardInputClient boardInput() { return ((FcboardApplication)getApplication()).boardInput(); }
    private NativeScenePlugin nativeScene;
    void setNativeScene(NativeScenePlugin scene) { nativeScene=scene; }
    void setInkSurface(String owner,NativeInkView input,android.widget.FrameLayout.LayoutParams bounds){
        if(nativeScene==null)throw new IllegalStateException("Native scene unavailable");
        nativeScene.setInput(owner,input,bounds);
    }
    void removeInkSurface(String owner,NativeInkView input){if(nativeScene!=null)nativeScene.removeInput(owner,input);}
    void setInkInput(NativeInkPlugin plugin) { inkInput = plugin; }
    @Override public boolean dispatchKeyEvent(KeyEvent event) {
        return boardInput().dispatchKey(event) || super.dispatchKeyEvent(event);
    }
    // DecorView owns a single touch sequence. Keep its DOWN so locking the
    // sideboard mid-drag can cancel only that device's web/widget gesture.
    private MotionEvent windowDown;
    private boolean windowTouch(MotionEvent event) {
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
            if (windowDown != null) { windowDown.recycle(); windowDown = null; }
            if (action == MotionEvent.ACTION_DOWN) windowDown = MotionEvent.obtainNoHistory(event);
        }
        return super.dispatchTouchEvent(event);
    }
    void cancelPanelWindowTouch(int device) {
        if (windowDown == null || windowDown.getDeviceId() != device) return;
        MotionEvent cancel = windowDown;
        windowDown = null;
        cancel.setAction(MotionEvent.ACTION_CANCEL);
        try { super.dispatchTouchEvent(cancel); } finally { cancel.recycle(); }
    }
    @Override public boolean dispatchTouchEvent(MotionEvent event) {
        if (!startupReleased) return true;
        BoardPerformance.reportInputDelay(android.os.SystemClock.uptimeMillis()-event.getEventTime());
        NativeInkPlugin input = inkInput;
        if (input != null && input.blocksPointer(event)) return true;
        visualControl.physicalTouch(getWindow(), event);
        if (input != null && input.dispatchInput(event, this::windowTouch)) {
            if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
                getWindow().getDecorView().requestUnbufferedDispatch(event);
            }
            return true;
        }
        return windowTouch(event);
    }
    boolean blocksPanelPointer(MotionEvent event) {
        NativeInkPlugin input = inkInput;
        return input != null && input.blocksPointer(event);
    }
    @Override public boolean dispatchGenericMotionEvent(MotionEvent event) {
        return blocksPanelPointer(event) || super.dispatchGenericMotionEvent(event);
    }
    private static volatile boolean foreground;
    static boolean isForeground() { return foreground; }
    @Override public void onStart() { super.onStart(); boardInput().setVisible(true); }
    @Override public void onStop() { boardInput().setVisible(false); super.onStop(); }
    @Override public void onResume() {
        super.onResume();
        foreground = true;
        boardInput().setForeground(true);
    }
    @Override public void onPause() { foreground = false; boardInput().setForeground(false); visualControl.pause(); super.onPause(); }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        startup("activity.create");
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        registerPlugin(ClassroomPlugin.class);
        registerPlugin(RecordingExportPlugin.class);
        registerPlugin(RecordingCapturePlugin.class);
        registerPlugin(LocalSpeechPlugin.class);
        registerPlugin(CloudSpeechPlugin.class);
        registerPlugin(DuplexSpeechPlugin.class);
        registerPlugin(SystemTtsPlugin.class);
        registerPlugin(DigitalInkPlugin.class);
        registerPlugin(TranslationPlugin.class);
        registerPlugin(LocalInferencePlugin.class);
        registerPlugin(NativeInkPlugin.class);
        registerPlugin(NativeScenePlugin.class);
        registerPlugin(NativeEraserPlugin.class);
        registerPlugin(SystemSpeechPlugin.class);
        registerPlugin(NetworkPlugin.class);
        registerPlugin(ProjectionPlugin.class);
        registerPlugin(QuickTransferPlugin.class);
        registerPlugin(ProjectionNativePlugin.class);
        registerPlugin(VotingPlugin.class);
        registerPlugin(MediaPlugin.class);
        registerPlugin(LiveRollCallPlugin.class);
        registerPlugin(BoardFilePlugin.class);
        registerPlugin(MailPlugin.class);
        registerPlugin(SkizzePenPlugin.class);
        // Capacitor registers activity results while the Activity is still being created.
        super.onCreate(savedInstanceState);
        setVolumeControlStream(android.media.AudioManager.STREAM_MUSIC);
        splash.setOnExitAnimationListener(provider -> {
            if (startupReleased || getBridge() == null) provider.remove();
            else launchSplash = provider;
        });
        configureBoardWebView();
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    private void configureBoardWebView() {
        WebViewRecovery.install(this);
        // Native toolbar labels are 6sp / 6.7dp. WebView defaults to an 8px minimum.
        // https://developer.android.com/reference/android/webkit/WebSettings#setMinimumFontSize(int)
        if (getBridge() != null && getBridge().getWebView() != null) {
            com.getcapacitor.Bridge bridge = getBridge();
            android.net.Uri origin = android.net.Uri.parse(bridge.getLocalUrl());
            bridge.setWebViewClient(new com.getcapacitor.BridgeWebViewClient(bridge) {
                @Override public android.webkit.WebResourceResponse shouldInterceptRequest(
                        android.webkit.WebView view, android.webkit.WebResourceRequest request) {
                    android.webkit.WebResourceResponse courseware =
                        CoursewareSource.intercept(MainActivity.this, origin, request);
                    return courseware != null ? courseware : super.shouldInterceptRequest(view, request);
                }
            });
            getBridge().getWebView().getSettings().setMinimumFontSize(1);
            getBridge().getWebView().getSettings().setMinimumLogicalFontSize(1);
        }
    }
    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused) boardInput().recheckTouchMapping();
        if (focused && getResources().getConfiguration().orientation == android.content.res.Configuration.ORIENTATION_LANDSCAPE) {
            androidx.core.view.WindowInsetsControllerCompat bars =
                androidx.core.view.WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
            bars.setSystemBarsBehavior(androidx.core.view.WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            bars.hide(androidx.core.view.WindowInsetsCompat.Type.systemBars());
        }
    }
    @Override public void onDestroy() {
        removeLaunchSplash();
        if (windowDown != null) { windowDown.recycle(); windowDown = null; }
        super.onDestroy();
        inkWork.shutdown();
    }
}
