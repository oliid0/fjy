package com.fcjy.fcboard;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.TextView;
import android.widget.Toast;
import org.json.JSONArray;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** User-started microphone service. A tap opens one command window. */
public final class VoiceOrbService extends Service {
    private static final java.util.regex.Pattern WAKE = java.util.regex.Pattern.compile(
        "^(?:嘿[，,、 ]*小方|hey[，, ]+xiao\\s*fang(?![a-z]))[，,。.!！?？、 ]*",
        java.util.regex.Pattern.CASE_INSENSITIVE);
    static volatile boolean running, wakeEnabled;
    private static final int RATE = 16000;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private volatile boolean closed;
    private volatile long listenUntil;
    private TextView orb;
    private boolean capturing;
    private long retryDelay = 1000;
    private final Runnable refresh = this::refresh;
    private void refresh() {
        if (closed) return;
        if (!capturing && (wakeEnabled || listenUntil > SystemClock.elapsedRealtime())) {
            capturing = true;
            worker.execute(this::capture);
        }
    }
    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        android.content.SharedPreferences prefs = getSharedPreferences("system-assistant", MODE_PRIVATE);
        if (intent == null && !prefs.getBoolean("enabled", false)) { stopSelf(); return START_NOT_STICKY; }
        wakeEnabled = intent == null ? prefs.getBoolean("wake", false) : intent.getBooleanExtra("wake", false);
        try {
            NotificationManager notifications = getSystemService(NotificationManager.class);
            String channel = "fcboard-assistant";
            notifications.createNotificationChannel(new NotificationChannel(channel, "系统语音助手", NotificationManager.IMPORTANCE_LOW));
            PendingIntent settings = PendingIntent.getActivity(this, 0, new Intent(this, AssistantSettingsActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            startForeground(34, new Notification.Builder(this, channel)
                .setSmallIcon(android.R.drawable.ic_btn_speak_now).setContentTitle("白板语音助手")
                .setContentText(wakeEnabled ? "正在监听唤醒词" : "点击语音球说话")
                .setContentIntent(settings).setOngoing(true).build());
            if (orb == null) showOrb();
            if (intent != null && intent.getBooleanExtra("listen", false)) {
                listenUntil = SystemClock.elapsedRealtime() + 15000;
                orb.setText("请说");
            }
            prefs.edit().putBoolean("enabled", true).putBoolean("wake", wakeEnabled).apply();
            running = true;
            refresh();
        } catch (RuntimeException error) {
            prefs.edit().remove("enabled").apply();
            report(error.toString());
            stopSelf();
            return START_NOT_STICKY;
        }
        return START_STICKY;
    }
    private void showOrb() {
        TextView view = new TextView(this);
        view.setText("小方");
        view.setContentDescription("点击小方说话，长按管理语音助手");
        view.setTextColor(0xffffffff);
        view.setGravity(Gravity.CENTER);
        GradientDrawable shape = new GradientDrawable();
        shape.setShape(GradientDrawable.OVAL);
        shape.setColor(0xff235a85);
        view.setBackground(shape);
        view.setOnClickListener(v -> {
            listenUntil = SystemClock.elapsedRealtime() + 15000;
            view.setText("请说");
            refresh();
        });
        view.setOnLongClickListener(v -> {
            startActivity(new Intent(this, AssistantSettingsActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return true;
        });
        int size = Math.round(56 * getResources().getDisplayMetrics().density);
        WindowManager.LayoutParams params = new WindowManager.LayoutParams(size, size,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.END | Gravity.CENTER_VERTICAL;
        getSystemService(WindowManager.class).addView(view, params);
        orb = view;
    }
    private void report(String text) {
        main.post(() -> Toast.makeText(this, text, Toast.LENGTH_LONG).show());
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
        AudioRecord mic = null;
        MoonshineSpeech speech = null;
        try {
            if (otherRecorder(-1)) return;
            int minimum = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            if (minimum <= 0) throw new IllegalStateException("麦克风不支持 16 kHz");
            android.content.SharedPreferences prefs = getSharedPreferences("system-assistant", MODE_PRIVATE);
            boolean english = prefs.getBoolean("english", false);
            mic = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE,
                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(16000, minimum));
            try {
                mic.startRecording();
            } catch (IllegalStateException busy) {
                retryDelay = Math.min(8000, retryDelay * 2);
                return;
            }
            if (mic.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING || silenced(mic)) {
                retryDelay = Math.min(8000, retryDelay * 2);
                return;
            }
            speech = new MoonshineSpeech(this);
            String session = speech.start().getString("session");
            if (listenUntil != 0) listenUntil = SystemClock.elapsedRealtime() + 15000;
            byte[] buffer = new byte[3200];
            long check = 0;
            while (!closed && (wakeEnabled || listenUntil > SystemClock.elapsedRealtime())) {
                long now = SystemClock.elapsedRealtime();
                if (now >= check) {
                    if (english != prefs.getBoolean("english", false)) break;
                    check = now + 500;
                    if (otherRecorder(mic.getAudioSessionId())) break;
                    if (silenced(mic)) { retryDelay = Math.min(8000, retryDelay * 2); break; }
                    retryDelay = 1000;
                }
                int count = mic.read(buffer, 0, buffer.length);
                if (count <= 0) { retryDelay = Math.min(8000, retryDelay * 2); break; }
                JSONArray lines = speech.push(session, count == buffer.length ? buffer :
                    java.util.Arrays.copyOf(buffer, count), RATE).getJSONArray("lines");
                for (int i = 0; !closed && i < lines.length(); i++) {
                    String text = lines.getJSONObject(i).getString("text").trim();
                    java.util.regex.Matcher wake = WAKE.matcher(text);
                    if (wakeEnabled && wake.lookingAt()) {
                        listenUntil = now + 15000;
                        main.post(() -> { if (orb != null) orb.setText("请说"); });
                        text = text.substring(wake.end()).trim();
                    }
                    if (text.isEmpty() || listenUntil <= now) continue;
                    listenUntil = 0;
                    dispatch(text);
                    main.post(() -> { if (orb != null) orb.setText("小方"); });
                }
            }
        } catch (Exception | LinkageError error) {
            listenUntil = 0;
            report("语音助手：" + error.getMessage());
            main.post(this::stopSelf);
        } finally {
            if (mic != null) mic.release();
            if (speech != null) speech.release();
            main.post(() -> {
                capturing = false;
                if (orb != null && listenUntil <= SystemClock.elapsedRealtime()) orb.setText("小方");
                if (!closed) main.postDelayed(refresh, retryDelay);
            });
        }
    }
    private void dispatch(String text) {
        try {
            if (SystemVoiceActions.execute(this, text)) return;
            long cutoff = System.currentTimeMillis() - 60000;
            File[] expired = getCacheDir().listFiles(file -> file.getName().startsWith("voice-command-") &&
                file.lastModified() < cutoff);
            if (expired != null) for (File file : expired) file.delete();
            String token = UUID.randomUUID().toString();
            File file = new File(getCacheDir(), "voice-command-" + token);
            Files.write(file.toPath(), text.getBytes(StandardCharsets.UTF_8));
            try {
                startActivity(new Intent(this, MainActivity.class).putExtra("voiceToken", token)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP));
            } catch (RuntimeException error) { file.delete(); throw error; }
        } catch (Exception error) { report(error.toString()); }
    }
    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public void onDestroy() {
        closed = true;
        wakeEnabled = running = false;
        main.removeCallbacks(refresh);
        worker.shutdown();
        if (orb != null) getSystemService(WindowManager.class).removeView(orb);
        orb = null;
        super.onDestroy();
    }
}
