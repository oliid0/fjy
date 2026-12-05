package com.fcjy.fcboard;

import android.app.Service;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.ParcelFileDescriptor;
import com.getcapacitor.JSObject;
import android.os.RemoteException;
import ai.onnxruntime.OrtSession;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.CancellationException;

/** Private worker hosting the offline translator. */
public class LocalInferenceService extends Service {
    static final int INFER = 1, CANCEL = 2, INK_PACKS_CHANGED = 3, TRIM = 4, TRIM_TRANSLATION = 5;
    static final int MAX_INK_BYTES = 8 * 1024 * 1024;
    private static boolean sdkInitialized;
    private DigitalInkEngine ink;
    private TranslationEngine sdkTranslation;
    private volatile Messenger inkListener;
    static final long IDLE_MS = ModelPool.IDLE_MS;
    private ExecutorService worker;
    private final ExecutorService dictionaryWorker = Executors.newSingleThreadExecutor();
    private NativeLexicon lexicon;
    private final Map<String, Job> jobs = new ConcurrentHashMap<>();
    private volatile boolean closed;
    private ModelPool<NativePenModels> translationModels;
    private boolean constrained;

    @Override public void onCreate() {
        super.onCreate();
        constrained = FcboardApplication.constrainedDevice(this);
        // One direction may be resident. The worker closes it before opening another.
        translationModels = new ModelPool<>(1, IDLE_MS, key -> false);
        worker = Executors.newSingleThreadExecutor(task -> new Thread(() -> {
            android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
            task.run();
        }, "fcboard-local-model"));
    }
    static final class Job {
        final Bundle input;
        final Messenger reply;
        private boolean cancelled;
        private OrtSession.RunOptions running;
        Job(Bundle input, Messenger reply) { this.input = input; this.reply = reply; }
        synchronized boolean isCancelled() { return cancelled; }
        synchronized void check() { if (cancelled) throw new CancellationException("Inference cancelled"); }
        synchronized void cancel() {
            cancelled = true;
            if (running != null) try { running.setTerminate(true); } catch (Exception ignored) { }
        }
        synchronized void attach(OrtSession.RunOptions options) { check(); running = options; }
        synchronized void detach() { running = null; }
    }
    private final Messenger messenger = new Messenger(new Handler(Looper.getMainLooper(), message -> {
        String id = message.getData().getString("id", "");
        String operation = message.getData().getString("sdk");
        if (message.what == TRIM && !closed) {
            releaseModels();
        } else if (message.what == TRIM_TRANSLATION && !closed) {
            releaseTranslation();
        } else if (message.what == CANCEL) {
            if ("translate".equals(operation)) {
                if (sdkTranslation != null) sdkTranslation.cancel(id);
            } else if (operation != null) {
                if (ink != null) ink.cancel(id);
            } else {
                Job job = jobs.get(id);
                if (job != null) job.cancel();
            }
        } else if (message.what == INFER && message.replyTo != null && !closed) {
            if (operation != null) {
                handleSdk(operation, message.getData(), message.replyTo);
                return true;
            }
            Job job = new Job(message.getData(), message.replyTo);
            if (jobs.size() >= 8 || jobs.putIfAbsent(id, job) != null) {
                Bundle error = new Bundle(); error.putString("error", "Native inference queue full"); respond(id, job, error);
            } else if (!job.input.getBoolean("prepare") && job.input.getString("kind", "").equals("translation") && job.input.getString("source", "").equals("en") && job.input.getString("target", "").equals("zh")) {
                dictionaryWorker.execute(() -> lookup(id, job));
            } else worker.execute(() -> execute(id, job));
        }
        return true;
    }));
    private synchronized void initializeSdk() {
        if (!sdkInitialized) {
            // AndroidX Startup only runs in the app's default process.
            androidx.work.WorkManager.getInstance(getApplicationContext());
            com.google.mlkit.common.MlKit.initialize(getApplicationContext());
            sdkInitialized = true;
        }
    }

    @SuppressWarnings("deprecation")
    private void handleSdk(String operation, Bundle input, Messenger reply) {
        if (!"translate".equals(operation)) inkListener = reply;
        ParcelFileDescriptor descriptor = input.getParcelable("inkFile");
        DigitalInkEngine.Call call = new DigitalInkEngine.Call(input.getString("id", ""), input.getString("language", "zh-Hani-CN")) {
            private final java.util.concurrent.atomic.AtomicBoolean completed = new java.util.concurrent.atomic.AtomicBoolean();
            @Override JSObject read() throws Exception {
                if ("prepare".equals(operation)) {
                    return new JSObject("{\"strokes\":[[[10,10],[10,50]]]}");
                }
                if (descriptor == null) return new JSObject(input.getString("json", "{}"));
                try (java.io.InputStream source = new ParcelFileDescriptor.AutoCloseInputStream(descriptor);
                     java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream()) {
                    byte[] buffer = new byte[16384];
                    int count;
                    while ((count = source.read(buffer)) != -1) {
                        if (count > MAX_INK_BYTES - bytes.size()) throw new java.io.IOException("Handwriting selection is too large");
                        bytes.write(buffer, 0, count);
                    }
                    return new JSObject(bytes.toString("UTF-8"));
                }
            }
            @Override void resolve(JSObject value) { respond(value, null, null); }
            @Override void reject(String message, String code, JSObject data) { respond(data, message, code); }
            private void respond(JSObject json, String error, String code) {
                if (!completed.compareAndSet(false, true)) return;
                if (descriptor != null) try { descriptor.close(); } catch (java.io.IOException ignored) { }
                Bundle result = new Bundle();
                result.putString("id", id);
                result.putInt("processId", android.os.Process.myPid());
                if (json != null) result.putString("json", json.toString());
                if (error != null) {
                    result.putString("error", error);
                    result.putString("code", code);
                }
                sendReply(reply, 0, result);
            }
        };
        if ("translate".equals(operation)) {
            if (sdkTranslation == null) sdkTranslation = new TranslationEngine(this::initializeSdk);
            sdkTranslation.translate(call, input.getString("text", ""), input.getString("source", "auto"), input.getString("target", ""));
            return;
        }
        if (ink == null) ink = new DigitalInkEngine(this, constrained ? 1 : 2, this::packsChanged, this::initializeSdk);
        switch (operation) {
            case "prepare":
            case "recognize": ink.recognize(call); break;
            case "list": ink.listPacks(call); break;
            case "download": ink.changePack(call, input.getString("tag", ""), false); break;
            case "delete": ink.changePack(call, input.getString("tag", ""), true); break;
            default: call.reject("Invalid handwriting request", "HANDWRITING_INFERENCE_FAILED", null);
        }
    }

    private void packsChanged(JSObject data) {
        Messenger listener = inkListener;
        if (listener == null) return;
        Bundle result = new Bundle();
        result.putString("json", data.toString());
        sendReply(listener, INK_PACKS_CHANGED, result);
    }
    private static void sendReply(Messenger target, int which, Bundle result) {
        Message response = Message.obtain();
        response.what = which;
        response.setData(result);
        try { target.send(response); } catch (RemoteException ignored) { /* Requester has gone. */ }
    }

    private NativeLexicon dictionary() throws Exception {
        if (lexicon == null) lexicon = new NativeLexicon(this);
        return lexicon;
    }
    private void lookup(String id, Job job) {
        Bundle result = new Bundle();
        try {
            job.check();
            if (closed) throw new java.util.concurrent.CancellationException();
            String text = dictionary().lookup(job.input.getString("text", ""));
            job.check();
            if (text == null) { worker.execute(() -> execute(id, job)); return; }
            result.putString("language", "en"); result.putString("translation", text); result.putString("engine", "dictionary");
        } catch (Exception error) { result.putString("error", "Local dictionary failed: " + error.getMessage()); }
        jobs.remove(id, job); respond(id, job, result);
    }
    private void execute(String id, Job job) {
        Bundle result = new Bundle();
        ModelPool.Lease<NativePenModels> lease = null;
        boolean success = false;
        try {
            job.check();
            if (closed) throw new CancellationException();
            String key = job.input.getString("source") + ":" + job.input.getString("target");
            lease = translationModels.acquire(key, () -> new NativePenModels(this, constrained));
            if (job.input.getBoolean("prepare")) {
                lease.value().prepare(job.input.getString("source"), job.input.getString("target"));
            } else {
                result = lease.value().infer(job);
            }
            job.check();
            success = true;
        } catch (Exception | LinkageError error) {
            result.putString("error", "Local model inference failed: " + error.getMessage());
        } finally {
            if (lease != null) lease.release(!closed && (success || job.isCancelled() && lease.value().isLoaded()));
            jobs.remove(id, job);
        }
        respond(id, job, result);
    }
    private static void respond(String id, Job job, Bundle result) {
        result.putString("id", id);
        result.putInt("processId", android.os.Process.myPid());
        sendReply(job.reply, 0, result);
    }
    @Override public IBinder onBind(Intent intent) { return messenger.getBinder(); }
    @Override public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (closed) return;
        if (level >= TRIM_MEMORY_BACKGROUND || level >= TRIM_MEMORY_RUNNING_LOW && level < TRIM_MEMORY_UI_HIDDEN) releaseModels();
    }
    @Override public void onLowMemory() {
        super.onLowMemory();
        if (!closed) releaseModels();
    }
    private void releaseModels() {
        if (ink != null) ink.trim();
        releaseTranslation();
    }
    private void releaseTranslation() {
        if (sdkTranslation != null) sdkTranslation.trim();
        // Run after any model creation already queued before this release.
        worker.execute(translationModels::trim);
        dictionaryWorker.execute(() -> lexicon = null);
    }
    @Override public void onDestroy() {
        closed = true;
        inkListener = null;
        if (ink != null) ink.close();
        if (sdkTranslation != null) sdkTranslation.close();
        translationModels.close();
        for (Job job : jobs.values()) job.cancel();
        dictionaryWorker.execute(() -> lexicon = null); dictionaryWorker.shutdown();
        worker.shutdown(); super.onDestroy();
    }
}
