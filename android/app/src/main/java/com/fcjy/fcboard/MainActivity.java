package com.fcjy.fcboard;

import android.os.Bundle;
import android.view.WindowManager;
import android.view.MotionEvent;
import android.view.KeyEvent;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapacitorWebView;
import com.getcapacitor.WebViewListener;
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
    private android.widget.FrameLayout launchCover;
    private final java.util.List<Runnable> startupCallbacks = new java.util.ArrayList<>();
    private boolean startupPending, startupReleased, webPresented;
    private final Runnable startupFrameTimeout = () -> {
        startup("web.frame-timeout");
        presentWebTools();
    };
    private final Runnable startupVisualTimeout = () -> {
        if (isFinishing() || isDestroyed() || webPresented) return;
        startup("web.visual-timeout");
        presentWebTools();
    };
    boolean isBoardUsable() { return webPresented; }

    void boardReady(boolean nativeFrame, Runnable complete) {
        if (webPresented) {
            complete.run();
            return;
        }
        startupCallbacks.add(complete);
        if (startupPending) return;
        startupPending = true;
        android.webkit.WebView web = getBridge().getWebView();
        web.postDelayed(startupVisualTimeout, 1200);
        startup(nativeFrame ? "native.input-ready" : "web.fallback-ready");
        // Wait for the first window frame that includes the final overlays.
        web.postVisualStateCallback(0, new android.webkit.WebView.VisualStateCallback() {
            @Override public void onComplete(long requestId) {
                if (isFinishing() || isDestroyed() || webPresented) return;
                web.removeCallbacks(startupVisualTimeout);
                android.view.ViewTreeObserver observer = web.getViewTreeObserver();
                if (android.os.Build.VERSION.SDK_INT >= 29 && web.isHardwareAccelerated() && observer.isAlive()) {
                    observer.registerFrameCommitCallback(() -> web.post(MainActivity.this::presentWebTools));
                    // The archived low-end trace needed 267 ms for a window draw.
                    web.postDelayed(startupFrameTimeout, 320);
                    web.invalidate();
                } else {
                    web.postOnAnimation(MainActivity.this::presentWebTools);
                }
            }
        });
    }
    private void releaseStartup() {
        if (startupReleased || isFinishing() || isDestroyed()) return;
        startupReleased = true;
        removeLaunchSplash();
        startup("board.input-enabled");
        boardInput().recheckTouchMapping();
    }

    private void presentWebTools() {
        if (webPresented || isFinishing() || isDestroyed()) return;
        webPresented = true;
        boardWeb.removeCallbacks(startupVisualTimeout);
        boardWeb.removeCallbacks(startupFrameTimeout);
        releaseStartup();
        startup("board.usable");
        reportFullyDrawn();
        for (Runnable complete : startupCallbacks) complete.run();
        startupCallbacks.clear();
        nativeStartup.completeRestore();
    }
    private void removeLaunchCover() {
        if (launchCover == null) return;
        if (launchCover.getParent() instanceof android.view.ViewGroup) {
            ((android.view.ViewGroup) launchCover.getParent()).removeView(launchCover);
        }
        launchCover = null;
    }
    private void removeLaunchSplash() {
        removeLaunchCover();
        if (launchSplash != null) {
            launchSplash.remove();
            launchSplash = null;
            startup("splash.removed");
        }
    }
    static void startup(String phase) {
        android.os.Trace.beginSection("FcboardStartup." + phase);
        android.util.Log.i("FcboardStartup",phase+" processMs="+(android.os.SystemClock.uptimeMillis()-android.os.Process.getStartUptimeMillis()));
        android.os.Trace.endSection();
    }
    private android.widget.FrameLayout sceneLayer;
    private NativeSceneView openingScene;
    private CapacitorWebView boardWeb;
    private NativeBoardStartup nativeStartup;
    private org.json.JSONObject openingProfile;
    NativeBoardStartup nativeStartup() { return nativeStartup; }

    android.widget.FrameLayout sceneLayer() { return sceneLayer; }
    NativeSceneView openingScene() { return openingScene; }

    @Override public void setContentView(int layoutResId) {
        if (layoutResId != com.getcapacitor.android.R.layout.capacitor_bridge_layout_main) {
            super.setContentView(layoutResId);
            return;
        }
        android.widget.FrameLayout host = new android.widget.FrameLayout(this);
        sceneLayer = new android.widget.FrameLayout(this);
        openingScene = new NativeSceneView(this, inkWork);
        sceneLayer.addView(openingScene, new android.widget.FrameLayout.LayoutParams(-1, -1));
        host.addView(sceneLayer, new android.widget.FrameLayout.LayoutParams(-1, -1));
        boardWeb = new CapacitorWebView(this, null);
        boardWeb.setId(com.getcapacitor.android.R.id.webview);
        boardWeb.setBackgroundColor(android.graphics.Color.TRANSPARENT);
        // Keep Chromium drawing beneath the splash. An alpha-zero WebView
        // defers the first expensive GPU draw until the toolbar is revealed.
        host.addView(boardWeb, new android.widget.FrameLayout.LayoutParams(-1, -1));
        // Some launchers skip the splash exit callback. Keep the same icon
        // until the platform hands us its splash or the board is usable.
        launchCover = new android.widget.FrameLayout(this);
        launchCover.setBackgroundColor(android.graphics.Color.WHITE);
        android.widget.ImageView logo = new android.widget.ImageView(this);
        logo.setImageResource(R.drawable.fcboard_icon);
        int size = Math.round(288 * getResources().getDisplayMetrics().density);
        launchCover.addView(logo, new android.widget.FrameLayout.LayoutParams(size, size, android.view.Gravity.CENTER));
        host.addView(launchCover, new android.widget.FrameLayout.LayoutParams(-1, -1));
        super.setContentView(host);
        startup("surface.preparing");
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
    void prepareOpeningInput(NativeInkPlugin plugin) {
        if (openingProfile == null || openingScene == null) return;
        plugin.prepareOpeningPage(openingProfile, () -> {
            if (isFinishing() || isDestroyed()) return;
            startup("native.opening-page");
            // Only fresh sheets have an opening profile and buffer contacts
            // until the editor takes ownership. Restores wait for boardReady.
            releaseStartup();
        });
    }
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
        int action = event.getActionMasked();
        BoardPerformance.reportTouch(event.getEventTime(),
            action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL);
        NativeInkPlugin input = inkInput;
        if (input != null && input.blocksPointer(event)) return true;
        visualControl.physicalTouch(getWindow(), event);
        if (input != null && input.dispatchInput(event, this::windowTouch)) {
            // Interactive panels report pens as fingers. Start delivery now,
            // keeping any history supplied by the digitizer on the same stream.
            if (event.getActionMasked() == MotionEvent.ACTION_DOWN &&
                    (event.getToolType(0) == MotionEvent.TOOL_TYPE_STYLUS ||
                     event.getToolType(0) == MotionEvent.TOOL_TYPE_FINGER)) {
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
        FcboardApplication app = (FcboardApplication)getApplication();
        nativeStartup = app.boardStartup();
        if (nativeStartup == null) {
            nativeStartup = new NativeBoardStartup(this);
            app.prepareBoardWebView();
        }
        String action = getIntent().getAction();
        if (savedInstanceState == null && (android.content.Intent.ACTION_MAIN.equals(action)
                || (action == null && getIntent().getData() == null))) {
            openingProfile = nativeStartup.openingProfile();
        }
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        bridgeBuilder.addWebViewListener(new WebViewListener() {
            @Override public void onPageStarted(android.webkit.WebView view) {
                if (!webPresented) startup("web.navigation");
            }
            @Override public void onPageCommitVisible(android.webkit.WebView view, String url) {
                if (!webPresented) startup("web.page-committed");
            }
            @Override public void onPageLoaded(android.webkit.WebView view) {
                if (!webPresented) startup("web.page-loaded");
            }
        });
        registerPlugin(NativeInkPlugin.class);
        registerPlugin(NativeScenePlugin.class);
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
        startup("bridge.created");
        // Interactive panels and TVs can omit extra picture processing
        // while the board is foreground. This preference is window-local.
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            android.view.Display display = getDisplay();
            if (display != null && display.isMinimalPostProcessingSupported()) {
                getWindow().setPreferMinimalPostProcessing(true);
            }
        }
        hideBoardSystemBars();
        setVolumeControlStream(android.media.AudioManager.STREAM_MUSIC);
        splash.setOnExitAnimationListener(provider -> {
            if (startupReleased || getBridge() == null) provider.remove();
            else {
                launchSplash = provider;
                removeLaunchCover();
                startup("splash.attached");
            }
        });
        configureBoardWebView();
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    private void configureBoardWebView() {
        WebViewRecovery.install(this);
        // The whiteboard toolbar uses small labels. WebView defaults to an 8px minimum.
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
        if (focused) {
            boardInput().recheckTouchMapping();
            hideBoardSystemBars();
        }
    }
    private void hideBoardSystemBars() {
        if (getResources().getConfiguration().orientation != android.content.res.Configuration.ORIENTATION_LANDSCAPE) return;
        androidx.core.view.WindowInsetsControllerCompat bars =
            androidx.core.view.WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        bars.setSystemBarsBehavior(androidx.core.view.WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        bars.hide(androidx.core.view.WindowInsetsCompat.Type.systemBars());
    }
    @Override public void onDestroy() {
        if (getBridge() != null) {
            getBridge().getWebView().removeCallbacks(startupVisualTimeout);
            getBridge().getWebView().removeCallbacks(startupFrameTimeout);
        }
        startupCallbacks.clear();
        removeLaunchSplash();
        if (windowDown != null) { windowDown.recycle(); windowDown = null; }
        super.onDestroy();
        inkWork.shutdown();
    }
}
