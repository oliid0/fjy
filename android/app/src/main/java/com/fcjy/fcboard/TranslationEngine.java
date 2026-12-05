package com.fcjy.fcboard;

import com.getcapacitor.JSObject;
import com.google.android.gms.tasks.Task;
import com.google.android.gms.tasks.Tasks;
import com.google.mlkit.common.model.DownloadConditions;
import com.google.mlkit.nl.languageid.LanguageIdentification;
import com.google.mlkit.nl.languageid.LanguageIdentifier;
import com.google.mlkit.nl.translate.TranslateLanguage;
import com.google.mlkit.nl.translate.Translation;
import com.google.mlkit.nl.translate.Translator;
import com.google.mlkit.nl.translate.TranslatorOptions;
import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** Language model downloads and inference stay in the compute process. */
final class TranslationEngine implements AutoCloseable {
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor(task -> new Thread(() -> {
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
        task.run();
    }, "fcboard-translation"));
    private final ArrayDeque<Request> waiting = new ArrayDeque<>();
    private final Set<Request> active = new HashSet<>();
    private final ModelPool<Translator> clients = new ModelPool<>(1, LocalInferenceService.IDLE_MS, key -> false);
    private final Runnable initializeSdk;
    private volatile boolean destroyed;

    TranslationEngine(Runnable initializeSdk) { this.initializeSdk = initializeSdk; }
    void trim() { clients.trim(); }

    abstract static class Call {
        final String id;
        Call(String id) { this.id = id; }
        abstract void resolve(JSObject value);
        abstract void reject(String message, String code);
    }

    private static final class Request {
        final Call call;
        final String id, text, source, target;
        final AtomicBoolean settled = new AtomicBoolean();
        java.util.concurrent.ScheduledFuture<?> timeout;
        ModelPool.Lease<Translator> translator;
        LanguageIdentifier identifier;
        Request(Call call, String text, String source, String target) {
            this.call = call;
            this.id = call.id;
            this.text = text;
            this.source = source;
            this.target = target;
        }
        void fail(String message) {
            if (settled.compareAndSet(false, true)) {
                if (timeout != null) timeout.cancel(false);
                call.reject(message, "NATIVE_INFERENCE_FAILED");
            }
        }
        void resolve(String source, String translation) {
            if (settled.compareAndSet(false, true)) {
                if (timeout != null) timeout.cancel(false);
                call.resolve(new JSObject().put("language", source).put("translation", translation));
            }
        }
    }
    private static String language(String tag) {
        String result = TranslateLanguage.fromLanguageTag(tag);
        if (result == null) throw new IllegalArgumentException("Local translation language unavailable: " + tag);
        return result;
    }
    void translate(Call call, String text, String source, String target) {
        Request request = new Request(call, text, source, target);
        if (!request.id.matches("[a-fA-F0-9-]{36}") || request.text.trim().isEmpty() || request.text.length() > 4000) {
            request.fail("Invalid translation request"); return;
        }
        if (destroyed) { request.fail("Local translation closed"); return; }
        submit(request, () -> {
            if (destroyed) { request.fail("Local translation closed"); return; }
            if (waiting.size() + active.size() >= 8) { request.fail("Local translation queue is full"); return; }
            waiting.add(request);
            // Download failures/timeouts are visible. A timeout never closes a client
            // still used by an SDK Task. The other request slot stays independent.
            request.timeout = worker.schedule(() -> {
                request.fail("Local translation timed out; check the downloaded language models and network");
                waiting.remove(request);
            }, 120, TimeUnit.SECONDS);
            pump();
        });
    }
    void cancel(String id) {
        if (destroyed) return;
        try {
            worker.execute(() -> {
                for (Request request : active) if (request.id.equals(id)) request.fail("Translation cancelled");
                waiting.removeIf(request -> {
                    if (!request.id.equals(id)) return false;
                    request.fail("Translation cancelled");
                    return true;
                });
            });
        } catch (java.util.concurrent.RejectedExecutionException ignored) { /* Worker has closed. */ }
    }
    private void submit(Request request, Runnable action) {
        try { worker.execute(action); }
        catch (java.util.concurrent.RejectedExecutionException error) { request.fail("Local translation closed"); }
    }
    private void pump() {
        if (!active.isEmpty() || destroyed) return;
        Request request = waiting.poll();
        if (request == null) return;
        if (request.settled.get()) { pump(); return; }
        active.add(request);
        try {
            initializeSdk.run();
            final String target = language(request.target);
            Task<String> source;
            if (request.source.equals("auto")) {
                request.identifier = LanguageIdentification.getClient();
                source = request.identifier.identifyLanguage(request.text);
            } else source = Tasks.forResult(request.source);
            Task<JSObject> actual = source.continueWithTask(worker, detected -> {
                if (request.identifier != null) { request.identifier.close(); request.identifier = null; }
                if (!detected.isSuccessful()) throw taskError(detected);
                if (destroyed || request.settled.get()) throw new java.util.concurrent.CancellationException();
                String from = language(detected.getResult());
                if (from.equals(target)) return Tasks.forResult(new JSObject().put("language", from).put("translation", request.text));
                request.translator = clients.acquire(from + ":" + target, () -> Translation.getClient(new TranslatorOptions.Builder().setSourceLanguage(from).setTargetLanguage(target).build()));
                // Both API and models live in this application, not another APK.
                return request.translator.value().downloadModelIfNeeded(new DownloadConditions.Builder().build())
                    .continueWithTask(worker, ready -> {
                        if (!ready.isSuccessful()) throw taskError(ready);
                        if (destroyed || request.settled.get()) throw new java.util.concurrent.CancellationException();
                        return request.translator.value().translate(request.text);
                    }).continueWith(worker, translated -> {
                        if (!translated.isSuccessful()) throw taskError(translated);
                        String value = translated.getResult();
                        if (value == null || value.trim().isEmpty() || value.length() > 10000) throw new IllegalStateException("Empty or oversized translation");
                        return new JSObject().put("language", from).put("translation", value);
                    });
            });
            actual.addOnCompleteListener(worker, done -> {
                boolean reusable = done.isSuccessful() && !destroyed && !request.settled.get();
                if (request.translator != null) { request.translator.release(reusable); request.translator = null; }
                if (!destroyed && !request.settled.get()) {
                    if (done.isSuccessful()) request.resolve(done.getResult().getString("language"), done.getResult().getString("translation"));
                    else request.fail("Local translation failed: " + taskError(done).getMessage());
                }
                finish(request);
            });
        } catch (Exception | LinkageError error) {
            request.fail("Local translation failed: " + error.getMessage());
            finish(request);
        }
        pump();
    }
    private static Exception taskError(Task<?> task) {
        return task.getException() != null ? task.getException() : new java.util.concurrent.CancellationException();
    }
    private void finish(Request request) {
        try {
            if (request.translator != null) request.translator.release(false);
        } finally {
            request.translator = null;
            try {
                if (request.identifier != null) request.identifier.close();
            } finally {
                request.identifier = null;
                active.remove(request);
                if (destroyed) { if (active.isEmpty()) worker.shutdown(); }
                else pump();
            }
        }
    }
    @Override public void close() {
        if (destroyed) return;
        destroyed = true;
        clients.close();
        worker.execute(() -> {
            for (Request request : waiting) request.fail("Local translation closed");
            waiting.clear();
            for (Request request : active) request.fail("Local translation closed");
            if (active.isEmpty()) worker.shutdown();
        });
    }
}
