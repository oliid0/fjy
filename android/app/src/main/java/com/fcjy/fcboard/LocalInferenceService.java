package com.fcjy.fcboard;

import android.app.Service;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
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
    static final int INFER = 1, CANCEL = 2, TRIM = 4, TRIM_TRANSLATION = 5;
    private static boolean sdkInitialized;
    private TranslationEngine sdkTranslation;
    static final long IDLE_MS = ModelPool.IDLE_MS;
    private ExecutorService worker;
    private final Handler fallbackTimer = new Handler(Looper.getMainLooper());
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
        final java.util.concurrent.atomic.AtomicBoolean responded = new java.util.concurrent.atomic.AtomicBoolean();
        Runnable fallback;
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
        boolean sdk = message.getData().getBoolean("sdk");
        if (message.what == TRIM && !closed) {
            releaseModels();
        } else if (message.what == TRIM_TRANSLATION && !closed) {
            releaseTranslation();
        } else if (message.what == CANCEL) {
            if (sdk) {
                if (sdkTranslation != null) sdkTranslation.cancel(id);
            } else {
                Job job = jobs.get(id);
                if (job != null) {
                    job.cancel();
                    if (job.fallback != null) fallbackTimer.removeCallbacks(job.fallback);
                }
            }
        } else if (message.what == INFER && message.replyTo != null && !closed) {
            if (sdk) {
                translateWithSdk(message.getData(), message.replyTo);
                return true;
            }
            Job job = new Job(message.getData(), message.replyTo);
            if (jobs.size() >= 8 || jobs.putIfAbsent(id, job) != null) {
                Bundle error = new Bundle(); error.putString("error", "Native inference queue full"); respond(id, job, error);
            } else {
                if (!job.input.getBoolean("prepare") &&
                    "en".equals(job.input.getString("source")) && "zh".equals(job.input.getString("target")) &&
                    NativeLexicon.canLookUp(job.input.getString("text", ""))) {
                    job.fallback = () -> dictionaryWorker.execute(() -> lookup(id, job));
                    fallbackTimer.postDelayed(job.fallback, 10000);
                }
                worker.execute(() -> execute(id, job));
            }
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

    private void translateWithSdk(Bundle input, Messenger reply) {
        TranslationEngine.Call call = new TranslationEngine.Call(input.getString("id", "")) {
            @Override void resolve(JSObject value) { respond(value, null, null); }
            @Override void reject(String message, String code) { respond(null, message, code); }
            private void respond(JSObject json, String error, String code) {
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
        if (sdkTranslation == null) sdkTranslation = new TranslationEngine(this::initializeSdk);
        sdkTranslation.translate(call, input.getString("text", ""), input.getString("source", "auto"), input.getString("target", ""));
    }

    private static void sendReply(Messenger target, int which, Bundle result) {
        Message response = Message.obtain();
        response.what = which;
        response.setData(result);
        try { target.send(response); } catch (RemoteException ignored) { /* Requester has gone. */ }
    }

    private synchronized NativeLexicon dictionary() throws Exception {
        if (lexicon == null) lexicon = new NativeLexicon(this);
        return lexicon;
    }
    private synchronized void clearDictionary() { lexicon = null; }

    private void checkShortTranslation(Job job, Bundle result) throws Exception {
        String word = job.input.getString("text", "").trim();
        String translated = result.getString("translation", "").trim();
        // With no surrounding context, the model can return an unrelated single
        // ideograph for a short English word. Check it against the bundled lexicon.
        if (!"en".equals(job.input.getString("source")) || !"zh".equals(job.input.getString("target"))
                || !word.matches("[A-Za-z]{1,3}") || translated.codePointCount(0, translated.length()) != 1
                || Character.UnicodeScript.of(translated.codePointAt(0)) != Character.UnicodeScript.HAN) return;
        String entry = dictionary().lookup(word);
        if (entry != null && !entry.contains(translated)) {
            result.putString("translation", entry);
            result.putString("engine", "dictionary");
        }
    }
    private void lookup(String id, Job job) {
        try {
            if (closed || job.responded.get()) return;
            job.check();
            String text = dictionary().lookup(job.input.getString("text", ""));
            job.check();
            if (text == null || !job.responded.compareAndSet(false, true)) return;
            job.cancel();
            Bundle result = new Bundle();
            result.putString("language", "en");
            result.putString("translation", text);
            result.putString("engine", "dictionary");
            respond(id, job, result);
        } catch (Exception error) {
            // The model request owns its result if the optional lookup fails.
        }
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
                try { checkShortTranslation(job, result); }
                catch (Exception ignored) { /* The optional dictionary may be unavailable. */ }
            }
            job.check();
            success = true;
        } catch (Exception | LinkageError error) {
            result.putString("error", "Local model inference failed: " + error.getMessage());
        } finally {
            if (lease != null) lease.release(!closed && (success || job.isCancelled() && lease.value().isLoaded()));
            jobs.remove(id, job);
        }
        if (job.fallback != null) fallbackTimer.removeCallbacks(job.fallback);
        if (job.responded.compareAndSet(false, true)) respond(id, job, result);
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
        releaseTranslation();
    }
    private void releaseTranslation() {
        if (sdkTranslation != null) sdkTranslation.trim();
        // Run after any model creation already queued before this release.
        worker.execute(translationModels::trim);
        dictionaryWorker.execute(this::clearDictionary);
    }
    @Override public void onDestroy() {
        closed = true;
        if (sdkTranslation != null) sdkTranslation.close();
        translationModels.close();
        fallbackTimer.removeCallbacksAndMessages(null);
        for (Job job : jobs.values()) job.cancel();
        dictionaryWorker.execute(this::clearDictionary); dictionaryWorker.shutdown();
        worker.shutdown(); super.onDestroy();
    }
}
