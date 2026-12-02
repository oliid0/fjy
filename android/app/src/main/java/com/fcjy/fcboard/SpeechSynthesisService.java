package com.fcjy.fcboard;

import android.app.Service;
import android.content.Intent;
import android.os.IBinder;
import java.io.File;
import java.util.concurrent.atomic.AtomicBoolean;

public final class SpeechSynthesisService extends Service {
    private volatile boolean destroyed;
    private static ModelPool<OfflineTtsEngine> warm;
    private ModelPool<OfflineTtsEngine> clients;
    private static final android.os.Handler idle = new android.os.Handler(android.os.Looper.getMainLooper());
    private static final Runnable release = () -> {
        if (warm != null) warm.close();
        warm = null;
    };
    @Override public void onCreate() {
        super.onCreate();
        idle.removeCallbacks(release);
        if (warm == null) {
            warm = new ModelPool<>(2, key -> false);
            warm.observe(getApplicationContext());
        }
        clients = warm;
    }
    @Override public IBinder onBind(Intent intent) {
        return new ISpeechSynthesis.Stub() {
            private final AtomicBoolean cancelled = new AtomicBoolean();
            public void cancel() { cancelled.set(true); }
            public void synthesize(String id, String text, String language) {
                File output = audioFile(SpeechSynthesisService.this, id);
                ModelPool.Lease<OfflineTtsEngine> lease = null;
                boolean success = false;
                try {
                    if (cancelled.get() || destroyed) throw new java.util.concurrent.CancellationException();
                    if (language == null) {
                        lease = clients.acquire("speech", () -> new OfflineTtsEngine(getApplicationContext()));
                        lease.value().synthesize(text, output, () -> cancelled.get() || destroyed);
                    } else systemVoice(id, text, language, output, cancelled);
                    if (cancelled.get() || destroyed) throw new java.util.concurrent.CancellationException();
                    success = true;
                } catch (Exception | LinkageError error) { throw new IllegalStateException(error.toString()); }
                finally {
                    if (lease != null) lease.release(success && !destroyed);
                    if (!success) output.delete();
                }
            }
        };
    }
    static File audioFile(android.content.Context context, String id) {
        if (id == null || !id.matches("[a-fA-F0-9-]{36}")) throw new IllegalArgumentException("Invalid speech request ID");
        return new File(context.getCacheDir(), "fcboard-tts-" + id + ".wav");
    }
    // Runs only on the bounded speech worker. Playback and file lifetime use the
    // same request id as bundled speech, including cancellation during startup.
    private void systemVoice(String id, String text, String language, File output,
                             AtomicBoolean cancelled) throws Exception {
        java.util.concurrent.CompletableFuture<Integer> ready = new java.util.concurrent.CompletableFuture<>();
        java.util.concurrent.CompletableFuture<Integer> done = new java.util.concurrent.CompletableFuture<>();
        android.speech.tts.TextToSpeech engine = new android.speech.tts.TextToSpeech(this, ready::complete);
        try {
            if (awaitVoice(ready, cancelled) != android.speech.tts.TextToSpeech.SUCCESS ||
                    engine.setLanguage(java.util.Locale.forLanguageTag(language)) < 0)
                throw new IllegalStateException("No installed speech voice for " + language);
            engine.setOnUtteranceProgressListener(new android.speech.tts.UtteranceProgressListener() {
                public void onStart(String utterance) {}
                public void onDone(String utterance) { done.complete(0); }
                public void onError(String utterance) { done.complete(-1); }
            });
            if (engine.synthesizeToFile(text, new android.os.Bundle(), output, id) != 0 ||
                    awaitVoice(done, cancelled) != 0) throw new IllegalStateException("Speech synthesis failed");
        } finally {
            engine.stop();
            engine.shutdown();
        }
    }

    private int awaitVoice(java.util.concurrent.Future<Integer> result, AtomicBoolean cancelled) throws Exception {
        long deadline = android.os.SystemClock.elapsedRealtime() + 15000;
        while (!cancelled.get() && !destroyed) {
            try { return result.get(100, java.util.concurrent.TimeUnit.MILLISECONDS); }
            catch (java.util.concurrent.TimeoutException timeout) {
                if (android.os.SystemClock.elapsedRealtime() >= deadline) throw timeout;
            }
        }
        throw new java.util.concurrent.CancellationException();
    }

    @Override public void onDestroy() {
        destroyed = true;
        idle.postDelayed(release, ModelPool.IDLE_MS);
        super.onDestroy();
    }
}
