package com.fcjy.fcboard;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.tasks.Task;
import com.google.android.gms.tasks.Tasks;
import com.google.mlkit.common.model.RemoteModelManager;
import com.google.mlkit.vision.digitalink.*;
import org.json.JSONArray;
import java.util.Set;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** Recognizes real pen trajectories locally, not a screenshot or language model. */
@CapacitorPlugin(name = "FcboardDigitalInk")
public class DigitalInkPlugin extends Plugin {
    private static final Executor DIRECT = Runnable::run;
    // Serialize short SDK submissions, never wait here for model checks or inference.
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor(task -> new Thread(() -> {
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
        task.run();
    }, "fcboard-ink-models"));
    private final java.util.concurrent.Semaphore inference = new java.util.concurrent.Semaphore(2);
    private final Set<Request> pending = ConcurrentHashMap.newKeySet();
    private final Set<String> verifiedLanguages = ConcurrentHashMap.newKeySet();
    private final java.util.Map<String, Long> languageRevisions = new ConcurrentHashMap<>();
    private volatile boolean closed;
    private DigitalInkPacks packs;
    private final ModelPool<DigitalInkRecognizer> clients = new ModelPool<>(2);
    @Override public void load() { clients.observe(getContext()); }
    @Override protected void handleOnStop() { clients.trim(); }
    private interface Action { void run() throws Exception; }
    private static final class Request {
        final PluginCall call;
        final String language;
        final AtomicBoolean settled = new AtomicBoolean();
        final long deadline = android.os.SystemClock.elapsedRealtime() + 120000;
        Request(PluginCall call, String language) {
            this.call = call; this.language = language;
        }
    }
    private static class ModelRequiredException extends Exception {
        final String tag;
        ModelRequiredException(String tag) { super("Handwriting language pack required: " + tag); this.tag = tag; }
    }

    private synchronized DigitalInkPacks packs() {
        if (packs == null) packs = new DigitalInkPacks(getContext(), () -> notifyListeners("packsChanged", packs.snapshot()), this::retireLanguage);
        return packs;
    }
    synchronized void retireLanguage(String tag) {
        languageRevisions.merge(tag, 1L, Long::sum);
        verifiedLanguages.remove(tag);
        clients.retire(tag);
        for (Request request : pending) {
            if (tag.equals(request.language)) fail(request, new ModelRequiredException(tag));
        }
    }
    private DigitalInkPacks.Result packResult(PluginCall call) {
        return new DigitalInkPacks.Result() {
            public void success(JSObject result) { call.resolve(result); }
            public void failure(Exception error) { call.reject("Handwriting language pack operation failed: " + error.getMessage(), error); }
        };
    }
    @PluginMethod public void cancel(PluginCall call) {
        String id = call.getString("id", "");
        if (!id.isEmpty()) for (Request request : pending) {
            if (id.equals(request.call.getString("id"))) fail(request, new CancellationException("Handwriting changed"));
        }
        call.resolve();
    }
    @PluginMethod public void listPacks(PluginCall call) { packs().list(packResult(call)); }
    @PluginMethod public void downloadPack(PluginCall call) { packs().operate(call.getString("tag", ""), false, packResult(call)); }
    @PluginMethod public void deletePack(PluginCall call) { packs().operate(call.getString("tag", ""), true, packResult(call)); }

    /** Prepare only the current language's registry after the board is visible.
     * No recognizer/session is kept alive just because the app started. */
    @PluginMethod public void prepare(PluginCall call) {
        worker.execute(() -> {
            try {
                if (closed) throw new IllegalStateException("Handwriting recognition closed");
                android.app.ActivityManager manager = (android.app.ActivityManager) getContext().getSystemService(android.content.Context.ACTIVITY_SERVICE);
                android.app.ActivityManager.MemoryInfo memory = new android.app.ActivityManager.MemoryInfo();
                if (manager != null) {
                    manager.getMemoryInfo(memory);
                    if (memory.lowMemory) { call.resolve(); return; }
                }
                model(call.getString("language", "zh-Hani-CN")).addOnCompleteListener(DIRECT, task -> {
                    if (task.isSuccessful()) call.resolve();
                    else call.reject("Handwriting preparation failed", failure(task));
                });
            } catch (Exception | LinkageError error) { call.reject("Handwriting preparation failed: " + error); }
        });
    }

    private void fail(Request request, Throwable error) {
        if (!request.settled.compareAndSet(false, true)) return;
        pending.remove(request);
        android.util.Log.w("FcboardInk", "Recognition failed for " + request.language, error);
        if (error instanceof ModelRequiredException) {
            ModelRequiredException missing = (ModelRequiredException) error;
            request.call.reject(missing.getMessage(), "HANDWRITING_MODEL_REQUIRED", missing, new JSObject().put("tag", missing.tag));
        } else {
            request.call.reject("Offline handwriting recognition failed: " + error.getMessage());
        }
    }
    private void succeed(Request request, JSObject value) {
        if (closed) { fail(request, new IllegalStateException("Handwriting recognition closed")); return; }
        if (!request.settled.compareAndSet(false, true)) return;
        pending.remove(request);
        if (value == null) request.call.resolve(); else request.call.resolve(value);
    }
    private void dispatch(Request request, Action action) {
        if (closed) { fail(request, new IllegalStateException("Handwriting recognition closed")); return; }
        if (request.settled.get()) return;
        if (android.os.SystemClock.elapsedRealtime() >= request.deadline) { fail(request, new java.util.concurrent.TimeoutException("Offline handwriting timed out")); return; }
        try {
            worker.execute(() -> {
                if (closed) { fail(request, new IllegalStateException("Handwriting recognition closed")); return; }
                if (request.settled.get()) return;
                try { action.run(); }
                catch (Exception | LinkageError error) { fail(request, error); }
            });
        } catch (RejectedExecutionException error) { fail(request, error); }
    }
    private Exception failure(Task<?> task) {
        if (task.isCanceled()) return new CancellationException("Handwriting task cancelled");
        return task.getException() != null ? task.getException() : new IllegalStateException("Handwriting task failed");
    }
    Task<Boolean> modelDownloaded(DigitalInkRecognitionModel model) {
        return RemoteModelManager.getInstance().isModelDownloaded(model);
    }
    DigitalInkRecognizer createRecognizer(DigitalInkRecognitionModel model) {
        return DigitalInkRecognition.getClient(DigitalInkRecognizerOptions.builder(model).build());
    }
    private Task<DigitalInkRecognitionModel> model(String language) throws Exception {
        if (!DigitalInkPacks.supported(language) && !language.equals("zxx-Zsym-x-shapes") && !language.equals("zxx-Zsye-x-emoji")) {
            throw new IllegalArgumentException("This offline handwriting language is not installed");
        }
        DigitalInkModels.install(getContext());
        DigitalInkRecognitionModelIdentifier identifier = DigitalInkRecognitionModelIdentifier.fromLanguageTag(language);
        if (identifier == null) throw new IllegalStateException("Unsupported handwriting model");
        DigitalInkRecognitionModel model = DigitalInkRecognitionModel.builder(identifier).build();
        if (verifiedLanguages.contains(language)) return Tasks.forResult(model);
        long revision = languageRevisions.getOrDefault(language, 0L);
        // ML Kit 18.1 registers all 725 catalog groups on its first process use.
        // On slow storage that exceeds 20s even with all bundled bytes present.
        // Keep the original ink pending while this native background work completes.
        return Tasks.withTimeout(modelDownloaded(model), 90, TimeUnit.SECONDS).continueWithTask(DIRECT, status -> {
            if (!status.isSuccessful()) throw failure(status);
            if (!Boolean.TRUE.equals(status.getResult())) throw new ModelRequiredException(language);
            synchronized (this) {
                if (revision != languageRevisions.getOrDefault(language, 0L)) throw new ModelRequiredException(language);
                verifiedLanguages.add(language);
            }
            return Tasks.forResult(model);
        });
    }

    @PluginMethod public void recognize(PluginCall call) {
        if (pending.size() >= 16) { call.reject("Offline handwriting queue is full; try a smaller selection"); return; }
        Request request = new Request(call, call.getString("language", "zh-Hani-CN"));
        pending.add(request);
        dispatch(request, () -> {
            JSONArray strokes = call.getArray("strokes", new JSArray());
            if (strokes.length() < 1 || strokes.length() > 3000) throw new IllegalArgumentException("Invalid handwriting strokes");
            Ink.Builder ink = Ink.builder();
            int count = 0;
            for (int index = 0; index < strokes.length(); index++) {
                JSONArray points = strokes.getJSONArray(index);
                if (points.length() == 0) continue;
                Ink.Stroke.Builder stroke = Ink.Stroke.builder();
                for (int point = 0; point < points.length(); point++) {
                    if (++count > 120000) throw new IllegalArgumentException("Handwriting selection is too large");
                    JSONArray xy = points.getJSONArray(point);
                    double x = xy.getDouble(0), y = xy.getDouble(1);
                    if (!Double.isFinite(x) || !Double.isFinite(y) || Math.abs(x) > 1e7 || Math.abs(y) > 1e7) throw new IllegalArgumentException("Invalid handwriting point");
                    // Original scene samples contain no real timestamps. The SDK
                    // accepts untimed points; artificial 1ms timing distorts speed.
                    stroke.addPoint(Ink.Point.create((float)x, (float)y));
                }
                ink.addStroke(stroke.build());
            }
            if (ink.isEmpty()) throw new IllegalArgumentException("No handwriting in selection");
            JSObject area = call.getObject("writingArea");
            RecognitionContext context = area == null ? null : RecognitionContext.builder()
                .setPreContext("")
                .setWritingArea(new WritingArea((float)area.getDouble("width"), (float)area.getDouble("height"))).build();
            model(request.language).addOnCompleteListener(DIRECT, ready -> dispatch(request, new Action() {
                public void run() throws Exception {
                if (!ready.isSuccessful()) throw failure(ready);
                // Each request owns its client; do not assume concurrent use of one client.
                // Async ML Kit tasks outlive dispatch(). Bound real inference,
                // not only Java dispatch, so parallel pen regions cannot load
                // an unbounded number of native clients on small ARM boards.
                if (!inference.tryAcquire()) {
                    worker.schedule(() -> dispatch(request, this), 40, TimeUnit.MILLISECONDS);
                    return;
                }
                if (closed || request.settled.get()) { inference.release(); return; }
                ModelPool.Lease<DigitalInkRecognizer> lease;
                try { lease = clients.acquire(request.language, () -> createRecognizer(ready.getResult())); }
                catch (Exception | LinkageError error) { inference.release(); throw error; }
                Task<RecognitionResult> actual;
                try { actual = context == null ? lease.value().recognize(ink.build()) : lease.value().recognize(ink.build(), context); }
                catch (Exception | LinkageError error) { lease.release(false); inference.release(); throw error; }
                // A timeout does not cancel the underlying Task. Keep its client alive
                // until actual completion, even after deletion, timeout or plugin unload.
                actual.addOnCompleteListener(DIRECT, ignored -> {
                    try { lease.release(ignored.isSuccessful() && !request.settled.get()); } finally { inference.release(); }
                });
                Tasks.withTimeout(actual, 25, TimeUnit.SECONDS).addOnCompleteListener(DIRECT, result -> dispatch(request, () -> {
                    if (!result.isSuccessful()) throw failure(result);
                    JSArray candidates = new JSArray();
                    for (RecognitionCandidate candidate : result.getResult().getCandidates()) candidates.put(candidate.getText());
                    succeed(request, new JSObject().put("candidates", candidates).put("engine", "mlkit-digital-ink-18.1.0"));
                }));
                }
            }));
        });
    }

    @Override protected void handleOnDestroy() {
        closed = true;
        clients.close();
        if (packs != null) packs.close();
        for (Request request : pending) fail(request, new IllegalStateException("Handwriting recognition closed"));
        worker.shutdown();
    }
}
