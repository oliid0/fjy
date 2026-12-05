package com.fcjy.fcboard;

import android.app.*;
import android.content.Context;
import android.content.Intent;
import android.graphics.PixelFormat;
import android.media.*;
import android.os.*;
import android.provider.Settings;
import android.view.*;
import android.webkit.*;
import android.widget.Toast;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.*;

public final class VoiceWakeService extends Service {
    private static final java.util.regex.Pattern WAKE = java.util.regex.Pattern.compile(
        "^(?:嘿|嗨|hey)[，,、 ]*(?:white\\s*board(?![a-z])|小\\s*方|xiao\\s*fang(?![a-z]))[，,。.!！?？、 ]*",
        java.util.regex.Pattern.CASE_INSENSITIVE);

    static VoiceWakeService active;
    static Runnable stopped;
    static volatile boolean hostCapturing;
    static volatile String state = "hidden";
    static java.util.function.Consumer<String> startup;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor(task -> new Thread(() -> {
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
        task.run();
    }, "fcboard-voice-wake"));
    private volatile boolean closed;
    private volatile long handoffUntil;
    private boolean capturing;
    private java.util.concurrent.CompletableFuture<Void> microphoneReleased = java.util.concurrent.CompletableFuture.completedFuture(null);
    private WebView window;
    private WindowManager.LayoutParams layout;
    private Integer dragX, dragY;
    private final Runnable refresh = this::refresh;

    static boolean permitted(Context context) {
        return Settings.canDrawOverlays(context) && accessibilityEnabled(context);
    }
    static boolean accessibilityEnabled(Context context) {
        android.view.accessibility.AccessibilityManager manager = context.getSystemService(android.view.accessibility.AccessibilityManager.class);
        for (android.accessibilityservice.AccessibilityServiceInfo service : manager.getEnabledAccessibilityServiceList(-1)) {
            android.content.pm.ServiceInfo info = service.getResolveInfo().serviceInfo;
            if (info.packageName.equals(context.getPackageName()) && info.name.equals(VoiceAccessibilityService.class.getName())) return true;
        }
        return false;
    }
    static void captureOwner(boolean claimed, Runnable ready) {
        hostCapturing = claimed;
        VoiceWakeService service = active;
        if (service == null || !claimed) { ready.run(); return; }
        synchronized (service) {
            service.microphoneReleased.thenRun(() -> service.main.post(ready));
        }
    }
    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            if (!permitted(this)) throw new IllegalStateException("需要无障碍和悬浮窗权限");
            NotificationManager notifications = getSystemService(NotificationManager.class);
            String channel = "fcboard-voice-wake";
            notifications.createNotificationChannel(new NotificationChannel(channel, "语音唤醒", NotificationManager.IMPORTANCE_LOW));
            PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            startForeground(34, new Notification.Builder(this, channel)
                .setSmallIcon(android.R.drawable.ic_btn_speak_now).setContentTitle("白板语音指令")
                .setContentText("语音唤醒已开启").setContentIntent(open).setOngoing(true).build());
            active = this;
            refresh();
            if (startup != null) startup.accept(null);
            return START_STICKY;
        } catch (RuntimeException error) {
            if (startup != null) startup.accept(error.toString());
            stopSelf(); return START_NOT_STICKY;
        } finally { startup = null; }
    }
    private void refresh() {
        main.removeCallbacks(refresh);
        if (closed) return;
        if (!capturing) {
            capturing = true;
            worker.execute(this::capture);
        }
        main.postDelayed(refresh, 500);
    }
    private void showOrb() {
        window = new WebView(this);
        window.setBackgroundColor(0);
        window.getSettings().setJavaScriptEnabled(true);
        window.getSettings().setAllowFileAccess(false);
        window.getSettings().setAllowContentAccess(false);
        window.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                String path = request.getUrl().getPath();
                if ("orb.invalid".equals(request.getUrl().getHost()) && path != null &&
                        path.matches("/assets/[A-Za-z0-9_.-]+\\.js")) {
                    try { return new WebResourceResponse("application/javascript", "UTF-8", getAssets().open("public" + path)); }
                    catch (IOException ignored) { }
                }
                return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
            }
        });
        window.addJavascriptInterface(new Object() {
            @JavascriptInterface public String currentState() { return state; }
            @JavascriptInterface public void toggle() { main.post(() -> activate("", true)); }
            @JavascriptInterface public void move(double dx, double dy, boolean finished) {
                main.post(() -> moveWindow(dx, dy, finished));
            }
        }, "VoiceWindow");
        window.loadDataWithBaseURL("https://orb.invalid/", "<meta name='viewport' content='width=device-width,initial-scale=1'><body style='margin:0;background:transparent'><div id='root'></div><script type='module' src='/assets/voice-orb.js'></script>", "text/html", "UTF-8", null);
        int size = Math.round(64 * getResources().getDisplayMetrics().density);
        layout = new WindowManager.LayoutParams(size, size, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT);
        layout.gravity = Gravity.TOP | Gravity.LEFT;
        layout.x = getSharedPreferences("voice-orb", 0).getInt("x", getResources().getDisplayMetrics().widthPixels * 3 / 4);
        layout.y = getSharedPreferences("voice-orb", 0).getInt("y", getResources().getDisplayMetrics().heightPixels / 2);
        getSystemService(WindowManager.class).addView(window, layout);
        moveWindow(0, 0, true);
    }
    @Override public void onConfigurationChanged(android.content.res.Configuration configuration) {
        super.onConfigurationChanged(configuration);
        if (window != null) moveWindow(0, 0, true);
    }
    private void moveWindow(double dx, double dy, boolean finished) {
        if (closed || window == null) return;
        android.util.DisplayMetrics metrics = getResources().getDisplayMetrics();
        int width = Math.max(0, metrics.widthPixels - layout.width);
        if (finished) {
            layout.x = Math.max(0, Math.min(width, layout.x));
            dragX = dragY = null;
            getSharedPreferences("voice-orb", 0).edit().putInt("x", layout.x).putInt("y", layout.y).apply();
        } else {
            if (dragX == null) { dragX = layout.x; dragY = layout.y; }
            layout.x = Math.max(0, Math.min(width, dragX + (int)Math.round(dx * metrics.density)));
            layout.y = dragY + (int)Math.round(dy * metrics.density);
        }
        layout.y = Math.max(0, Math.min(metrics.heightPixels - layout.height, layout.y));
        getSystemService(WindowManager.class).updateViewLayout(window, layout);
    }
    static void update(String value) {
        state = value;
        if (active == null) return;
        if ("hidden".equals(value)) {
            active.hideOrb();
            return;
        }
        if (active.window == null) active.showOrb();
        active.window.evaluateJavascript(
            "window.renderVoiceState?.(" + JSONObject.quote(value) + ")", null);
    }
    private boolean otherRecorder(int ownSession) {
        AudioManager audio = getSystemService(AudioManager.class);
        java.util.List<android.media.AudioRecordingConfiguration> active = audio.getActiveRecordingConfigurations();
        if (ownSession == -1) return !active.isEmpty();
        if (active.size() > 1) return true;
        if (active.isEmpty()) return false;
        // An unprivileged caller may receive an anonymized session ID.
        int session = active.get(0).getClientAudioSessionId();
        return session > 0 && session != ownSession;
    }
    private boolean silenced(AudioRecord mic) {
        if (Build.VERSION.SDK_INT < 29) return false;
        android.media.AudioRecordingConfiguration config = mic.getActiveRecordingConfiguration();
        return config != null && config.isClientSilenced();
    }

    @android.annotation.SuppressLint("MissingPermission")
    private void capture() {
        String command = null;
        AudioRecord mic = null;
        try {
            if (closed) return;
            if (!permitted(this)) { main.post(this::stopSelf); return; }
            if (hostCapturing || SystemClock.elapsedRealtime() < handoffUntil || otherRecorder(-1)) return;
            try (WorkerBinding binding = new WorkerBinding(this, LocalSpeechService.class)) {
                ILocalSpeech engine = ILocalSpeech.Stub.asInterface(binding.await());
                String id = null;
                java.util.ArrayDeque<byte[]> preRoll = new java.util.ArrayDeque<>();
                long lastSpeech = 0;
                synchronized (this) {
                    if (hostCapturing || closed) return;
                    microphoneReleased = new java.util.concurrent.CompletableFuture<>();
                }
                int minimum = AudioRecord.getMinBufferSize(16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                mic = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, 16000,
                    AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(128000, minimum));
                mic.startRecording();
                byte[] buffer = new byte[3200];
                long checkPermissionAt = 0, checkAudioAt = 0;
                int audioSession = mic.getAudioSessionId();
                while (!hostCapturing && !closed) {
                    long now = SystemClock.elapsedRealtime();
                    if (now >= checkPermissionAt) {
                        if (!permitted(this)) { main.post(this::stopSelf); break; }
                        checkPermissionAt = now + 1000;
                    }
                    if (now >= checkAudioAt) {
                        if (silenced(mic) || otherRecorder(audioSession)) break;
                        checkAudioAt = now + 250;
                    }
                    int count = mic.read(buffer, 0, buffer.length);
                    if (count <= 0) break;
                    byte[] frame = count == buffer.length ? buffer : java.util.Arrays.copyOf(buffer, count);
                    if (id == null) {
                        if (preRoll.size() == 8) preRoll.removeFirst();
                        preRoll.addLast(frame.clone());
                        if (!engine.wakeSpeech(frame)) continue;
                        id = new JSONObject(engine.start(false)).getString("session");
                        java.io.ByteArrayOutputStream prefix = new java.io.ByteArrayOutputStream();
                        for (byte[] part : preRoll) prefix.write(part, 0, part.length);
                        frame = prefix.toByteArray();
                        preRoll.clear();
                        lastSpeech = SystemClock.elapsedRealtime();
                    }
                    JSONObject recognition = new JSONObject(engine.push(id, frame, 16000));
                    JSONArray lines = recognition.getJSONArray("lines");
                    if (recognition.optBoolean("activity")) lastSpeech = SystemClock.elapsedRealtime();
                    else if (SystemClock.elapsedRealtime() - lastSpeech >= 15000 && !engine.wakeSpeech(frame)) break;
                    for (int i = 0; i < lines.length(); i++) {
                        String text = lines.getJSONObject(i).getString("text").trim();
                        java.util.regex.Matcher match = WAKE.matcher(text);
                        if (match.lookingAt()) { command = text.substring(match.end()).trim(); break; }
                    }
                    if (command != null) break;
                }
            }
        } catch (Exception | LinkageError error) {
            command = null;
            if (!closed) main.post(() -> { Toast.makeText(this, error.toString(), Toast.LENGTH_LONG).show(); stopSelf(); });
        } finally {
            try { if (mic != null) mic.release(); }
            finally { synchronized (this) { microphoneReleased.complete(null); } }
            String result = command;
            main.post(() -> {
                capturing = false;
                if (!closed && !hostCapturing && result != null) activate(result, false);
            });
        }
    }
    private void activate(String text, boolean toggle) {
        if (closed) return;
        handoffUntil = SystemClock.elapsedRealtime() + 5000;
        try {
            if (!toggle) update("listening");
            File file = new File(getCacheDir(), "voice-command-" + UUID.randomUUID());
            try {
                Files.write(file.toPath(), new JSONObject().put("text", text).put("toggle", toggle).toString().getBytes(StandardCharsets.UTF_8));
                startActivity(new Intent(this, MainActivity.class).putExtra("voiceToken", file.getName())
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP));
            } catch (Exception error) { file.delete(); throw error; }
        } catch (Exception error) { update("hidden"); Toast.makeText(this, error.toString(), Toast.LENGTH_LONG).show(); }
    }
    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public void onDestroy() {
        closed = true;
        if (active == this) { active = null; if (stopped != null) stopped.run(); }
        main.removeCallbacks(refresh);
        worker.shutdown();
        state = "hidden";
        hideOrb();
        super.onDestroy();
    }
    private void hideOrb() {
        if (window != null) {
            if (window.isAttachedToWindow()) getSystemService(WindowManager.class).removeView(window);
            window.destroy(); window = null;
        }
    }
}
