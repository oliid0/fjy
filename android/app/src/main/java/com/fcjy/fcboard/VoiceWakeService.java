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
import com.getcapacitor.JSArray;
import com.k2fsa.sherpa.onnx.KeywordSpotter;
import com.k2fsa.sherpa.onnx.KeywordSpotterConfig;
import com.k2fsa.sherpa.onnx.OnlineStream;
import com.k2fsa.sherpa.onnx.Vad;
import com.k2fsa.sherpa.onnx.VadModelConfig;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.*;

public final class VoiceWakeService extends Service {
    private static final int RATE = 16000;
    // Mono PCM16. Keep 1.2 s of pre-roll and 3.2 s for the host handoff.
    private static final int FRAME_MS = 50;
    private static final int FRAME_BYTES = RATE * 2 * FRAME_MS / 1000;
    private static final int PRE_ROLL_FRAMES = 1200 / FRAME_MS;
    private static final int HANDOFF_FRAMES = 3200 / FRAME_MS;

    static volatile VoiceWakeService active;
    static volatile ClassroomPlugin host;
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
    private KeywordSpotter spotter;
    private WakeDetector detector;
    private boolean recordingFramePending;
    private long lastRecordingFrame;
    private final ArrayDeque<byte[]> wakeAudio = new ArrayDeque<>();
    private java.util.concurrent.CompletableFuture<Void> microphoneReleased = java.util.concurrent.CompletableFuture.completedFuture(null);
    private WebView window;
    private WindowManager.LayoutParams layout;
    private Integer dragX, dragY;
    private final Runnable refresh = this::refresh;

    static boolean requested(Context context) {
        return context.getSharedPreferences("voice-wake", MODE_PRIVATE).getBoolean("enabled", false);
    }
    static void request(Context context, boolean enabled) {
        context.getSharedPreferences("voice-wake", MODE_PRIVATE).edit().putBoolean("enabled", enabled).apply();
    }
    static boolean canListen(Context context) {
        return context.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) ==
            android.content.pm.PackageManager.PERMISSION_GRANTED && permitted(context);
    }
    private void permissionLost() {
        if (closed || canListen(this)) return;
        request(this, false);
        stopSelf();
    }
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
    static void captureOwner(boolean claimed, Consumer<JSArray> ready) {
        hostCapturing = claimed;
        VoiceWakeService service = active;
        if (service == null || !claimed) { ready.accept(new JSArray()); return; }
        synchronized (service) {
            service.microphoneReleased.thenRun(() -> service.main.post(() -> ready.accept(service.consumeWakeAudio())));
        }
    }
    private synchronized JSArray consumeWakeAudio() {
        JSArray result = new JSArray();
        if (!closed && SystemClock.elapsedRealtime() <= handoffUntil) {
            for (byte[] frame : wakeAudio) result.put(android.util.Base64.encodeToString(frame, android.util.Base64.NO_WRAP));
        }
        wakeAudio.clear();
        return result;
    }
    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            if (!requested(this)) {
                if (startup != null) startup.accept(null);
                stopSelf(startId);
                return START_NOT_STICKY;
            }
            if (!canListen(this)) {
                request(this, false);
                throw new IllegalStateException("需要麦克风、无障碍和悬浮窗权限");
            }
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
            request(this, false);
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
            @JavascriptInterface public void toggle() { main.post(() -> activate(true)); }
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

    private KeywordSpotter spotter() {
        if (spotter == null) {
            KeywordSpotterConfig config = new KeywordSpotterConfig();
            var model = config.getModelConfig();
            var transducer = model.getTransducer();
            String dir = "speech/kws/";
            transducer.setEncoder(dir + "encoder.int8.onnx");
            transducer.setDecoder(dir + "decoder.onnx");
            transducer.setJoiner(dir + "joiner.int8.onnx");
            model.setTokens(dir + "tokens.txt");
            model.setNumThreads(1);
            config.setKeywordsFile("voice-wake-keywords.txt");
            spotter = new KeywordSpotter(getAssets(), config);
        }
        return spotter;
    }

    private static float[] samples(byte[] frame) {
        float[] result = new float[frame.length / 2];
        for (int i = 0; i < result.length; i++) {
            result[i] = ((frame[2 * i] & 255) | (frame[2 * i + 1] << 8)) / 32768f;
        }
        return result;
    }

    private final class WakeDetector implements AutoCloseable {
        private final Vad vad;
        private final ArrayDeque<byte[]> recent = new ArrayDeque<>();
        private OnlineStream stream;
        private long silenceDeadline;

        WakeDetector() {
            spotter();
            VadModelConfig config = new VadModelConfig();
            config.getSileroVadModelConfig().setModel("speech/vad/silero_vad.onnx");
            config.getSileroVadModelConfig().setMinSpeechDuration(0.032f);
            vad = new Vad(getAssets(), config);
        }

        boolean accept(byte[] frame, long now) {
            if (recent.size() == PRE_ROLL_FRAMES) recent.removeFirst();
            recent.addLast(frame);
            float[] current = samples(frame);
            vad.acceptWaveform(current);
            boolean speaking = vad.isSpeechDetected();
            while (!vad.empty()) vad.pop();
            if (speaking) silenceDeadline = now + 800;
            if (stream != null && now >= silenceDeadline) {
                stream.release();
                stream = null;
            }
            if (stream == null) {
                if (!speaking) return false;
                stream = spotter.createStream("");
                for (byte[] part : recent) stream.acceptWaveform(samples(part), RATE);
            } else stream.acceptWaveform(current, RATE);
            while (spotter.isReady(stream)) spotter.decode(stream);
            return !spotter.getResult(stream).getKeyword().isEmpty();
        }

        void reset() {
            if (stream != null) { stream.release(); stream = null; }
            recent.clear();
            silenceDeadline = 0;
            vad.reset();
        }

        @Override public void close() {
            try { reset(); }
            finally { vad.release(); }
        }
    }

    /** Paused recording still owns the mic. Reuse its PCM for standby wake. */
    static void recordingAudio(byte[] pcm) {
        VoiceWakeService service = active;
        if (service == null || service.closed || !hostCapturing || service.recordingFramePending ||
            !("hidden".equals(state) || "paused".equals(state)) ||
            SystemClock.elapsedRealtime() < service.handoffUntil) return;
        service.recordingFramePending = true;
        service.worker.execute(() -> {
            boolean matched = false;
            try {
                if (service.closed || service.detector == null) return;
                long now = SystemClock.elapsedRealtime();
                if (now - service.lastRecordingFrame > 900) service.detector.reset();
                service.lastRecordingFrame = now;
                for (int offset = 0; offset < pcm.length; offset += FRAME_BYTES) {
                    byte[] frame = Arrays.copyOfRange(pcm, offset, Math.min(pcm.length, offset + FRAME_BYTES));
                    if (!service.detector.accept(frame, now)) continue;
                    service.detector.reset();
                    matched = true;
                    break;
                }
            } catch (Exception | LinkageError error) {
                android.util.Log.w("FcboardVoice", "Recording wake input failed", error);
            } finally {
                boolean wake = matched;
                service.main.post(() -> {
                    service.recordingFramePending = false;
                    if (wake && hostCapturing && ("hidden".equals(state) || "paused".equals(state))) service.activate(false);
                });
            }
        });
    }

    @android.annotation.SuppressLint("MissingPermission")
    private void capture() {
        AudioRecord mic = null;
        try {
            if (closed) return;
            if (!canListen(this)) { main.post(this::permissionLost); return; }
            if (detector == null) detector = new WakeDetector();
            if (hostCapturing || SystemClock.elapsedRealtime() < handoffUntil || otherRecorder(-1)) return;
            detector.reset();
            synchronized (this) {
                if (hostCapturing || closed) return;
                wakeAudio.clear();
                microphoneReleased = new java.util.concurrent.CompletableFuture<>();
            }
            int minimum = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            mic = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE,
                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(RATE / 2, minimum));
            mic.startRecording();
            byte[] buffer = new byte[FRAME_BYTES];
            long checkPermissionAt = 0, checkAudioAt = 0, claimDeadline = 0;
            int audioSession = mic.getAudioSessionId();
            while (!hostCapturing && !closed) {
                long now = SystemClock.elapsedRealtime();
                if (claimDeadline != 0 && now >= claimDeadline) break;
                if (now >= checkPermissionAt) {
                    if (!canListen(this)) { main.post(this::permissionLost); break; }
                    checkPermissionAt = now + 1000;
                }
                if (now >= checkAudioAt) {
                    if (silenced(mic) || otherRecorder(audioSession)) break;
                    checkAudioAt = now + 250;
                }
                int count = mic.read(buffer, 0, buffer.length);
                if (count <= 0) break;
                byte[] frame = Arrays.copyOf(buffer, count);
                if (claimDeadline != 0) {
                    synchronized (this) { if (wakeAudio.size() < HANDOFF_FRAMES) wakeAudio.addLast(frame); }
                } else if (detector.accept(frame, now)) {
                    synchronized (this) { wakeAudio.addAll(detector.recent); }
                    claimDeadline = now + 4500;
                    main.post(() -> { if (!hostCapturing && !closed) activate(false); });
                }
            }
        } catch (Exception | LinkageError error) {
            if (!closed) main.post(() -> { Toast.makeText(this, error.toString(), Toast.LENGTH_LONG).show(); stopSelf(); });
        } finally {
            try {
                if (mic != null) {
                    mic.release();
                    detector.reset();
                }
            } finally { synchronized (this) { microphoneReleased.complete(null); } }
            main.post(() -> capturing = false);
        }
    }
    private void activate(boolean toggle) {
        if (closed) return;
        handoffUntil = SystemClock.elapsedRealtime() + 5000;
        try {
            ClassroomPlugin board = host;
            boolean delivered = board != null && board.deliverForegroundWake(toggle);
            if (!toggle) update("listening");
            if (delivered) return;
            File file = new File(getCacheDir(), "voice-command-" + UUID.randomUUID());
            try {
                Files.write(file.toPath(), new JSONObject().put("text", "").put("toggle", toggle).toString().getBytes(StandardCharsets.UTF_8));
                startActivity(new Intent(this, MainActivity.class).putExtra("voiceToken", file.getName())
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP));
            } catch (Exception error) { file.delete(); throw error; }
        } catch (Exception error) { update("hidden"); Toast.makeText(this, error.toString(), Toast.LENGTH_LONG).show(); }
    }
    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public void onDestroy() {
        closed = true;
        if (active == this) {
            active = null;
            ClassroomPlugin board = host;
            if (board != null) board.voiceWakeStopped();
        }
        main.removeCallbacks(refresh);
        worker.execute(() -> {
            try {
                if (detector != null) { detector.close(); detector = null; }
            } finally {
                if (spotter != null) { spotter.release(); spotter = null; }
            }
        });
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
