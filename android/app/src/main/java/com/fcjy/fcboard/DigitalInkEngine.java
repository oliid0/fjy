package com.fcjy.fcboard;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import android.content.Context;
import java.util.function.Consumer;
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
class DigitalInkEngine implements AutoCloseable {
    abstract static class Call {
        final String id;
        final String language;
        Call(String id, String language) { this.id = id; this.language = language; }
        abstract JSObject read() throws Exception;
        boolean selectionSearch() { return false; }
        abstract void resolve(JSObject value);
        abstract void reject(String message, String code, JSObject data);
    }
    private final Context context;
    private final Consumer<JSObject> packsChanged;
    private final Runnable initializeSdk;
    private static final Executor DIRECT = Runnable::run;
    // Serialize short SDK submissions, never wait here for model checks or inference.
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor(task -> new Thread(() -> {
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
        task.run();
    }, "fcboard-ink-models"));
    private final BoardPerformance.Monitor performance;
    private final int limit;
    private final java.util.concurrent.ExecutorService inference;
    private volatile long boardBusyUntil;
    private volatile boolean pressure;
    private volatile boolean resourcePressure;
    private int running;
    private java.util.concurrent.ScheduledFuture<?> admissionRetry;
    private final java.util.ArrayDeque<Ready> ready = new java.util.ArrayDeque<>();
    private final Set<Request> pending = ConcurrentHashMap.newKeySet();
    private final java.util.Map<String, Task<DigitalInkRecognitionModel>> modelChecks = new ConcurrentHashMap<>();
    private final Set<String> verifiedLanguages = ConcurrentHashMap.newKeySet();
    private final java.util.Map<String, Long> languageRevisions = new ConcurrentHashMap<>();
    private volatile boolean closed;
    private DigitalInkPacks packs;
    private final ModelPool<DigitalInkRecognizer> clients;

    DigitalInkEngine(Context context, BoardPerformance.Monitor performance,
            Consumer<JSObject> packsChanged, Runnable initializeSdk) {
        this(context, performance, performance.tier.recognitionSlots,
            performance.tier.handwritingIdleMs, packsChanged, initializeSdk);
    }

    DigitalInkEngine(Context context, int limit, Consumer<JSObject> packsChanged, Runnable initializeSdk) {
        this(context, null, limit, ModelPool.IDLE_MS, packsChanged, initializeSdk);
    }

    private DigitalInkEngine(Context context, BoardPerformance.Monitor performance, int limit, long idleMs,
            Consumer<JSObject> packsChanged, Runnable initializeSdk) {
        this.context = context;
        this.performance = performance;
        this.limit = limit;
        this.packsChanged = packsChanged;
        this.initializeSdk = initializeSdk;
        java.util.concurrent.ThreadPoolExecutor decoder = (java.util.concurrent.ThreadPoolExecutor)
            Executors.newFixedThreadPool(limit, task -> new Thread(task, "fcboard-handwriting"));
        decoder.setKeepAliveTime(15, TimeUnit.SECONDS);
        decoder.allowCoreThreadTimeOut(true);
        inference = decoder;
        clients = new ModelPool<>(limit, idleMs);
        clients.observe(context.getApplicationContext());
    }

    private interface Action { void run() throws Exception; }
    private static final class Request {
        final Call call;
        final String language;
        final boolean warm, pen;
        final AtomicBoolean settled = new AtomicBoolean();
        final long deadline = android.os.SystemClock.elapsedRealtime() + 120000;
        Request(Call call, boolean warm) {
            this.call = call; this.language = call.language; this.warm = warm;
            pen = !warm && !call.selectionSearch();
        }
    }
    private static final class Ready {
        final Request request;
        final DigitalInkRecognitionModel model;
        final Ink ink;
        final RecognitionContext writingArea;
        Ready(Request request, DigitalInkRecognitionModel model, Ink ink, RecognitionContext writingArea) {
            this.request = request; this.model = model; this.ink = ink; this.writingArea = writingArea;
        }
    }

    private static class ModelRequiredException extends Exception {
        final String tag;
        ModelRequiredException(String tag) { super("Handwriting language pack required: " + tag); this.tag = tag; }
    }

    private synchronized DigitalInkPacks packs() {
        if (closed) throw new IllegalStateException("Handwriting recognition closed");
        if (packs == null) packs = new DigitalInkPacks(context, () -> packsChanged.accept(packs.snapshot()), this::retireLanguage);
        return packs;
    }
    synchronized void retireLanguage(String tag) {
        languageRevisions.merge(tag, 1L, Long::sum);
        verifiedLanguages.remove(tag);
        modelChecks.remove(tag);
        clients.retire(tag);
        for (Request request : pending) {
            if (tag.equals(request.language)) fail(request, new ModelRequiredException(tag));
        }
    }
    private DigitalInkPacks.Result packResult(Call call) {
        return new DigitalInkPacks.Result() {
            public void success(JSObject result) { call.resolve(result); }
            public void failure(Exception error) { call.reject("Handwriting language pack operation failed: " + error.getMessage(), "HANDWRITING_INFERENCE_FAILED", null); }
        };
    }
    void cancel(String id) {
        for (Request request : pending) {
            if (id.equals(request.call.id)) fail(request, new CancellationException("Handwriting changed"));
        }
    }
    void boardLoad(long until) {
        boardBusyUntil = until;
        drainSoon();
    }

    void listPacks(Call call) { submit(call, () -> packs().list(packResult(call))); }
    void changePack(Call call, String tag, boolean remove) {
        submit(call, () -> packs().operate(tag, remove, packResult(call)));
    }

    private void submit(Call call, Action action) {
        if (closed) {
            call.reject("Offline handwriting recognition closed", "HANDWRITING_INFERENCE_FAILED", null);
            return;
        }
        try {
            worker.execute(() -> {
                try { initializeSdk.run(); action.run(); }
                catch (Exception | LinkageError error) { reject(call, error); }
            });
        } catch (RejectedExecutionException error) { reject(call, error); }
    }

    private void fail(Request request, Throwable error) {
        if (!request.settled.compareAndSet(false, true)) return;
        pending.remove(request);
        reject(request.call, error);
        drainSoon();
    }
    private void reject(Call call, Throwable error) {
        if (error instanceof ModelRequiredException) {
            ModelRequiredException missing = (ModelRequiredException) error;
            call.reject(missing.getMessage(), "HANDWRITING_MODEL_REQUIRED", new JSObject().put("tag", missing.tag));
        } else if (error instanceof CancellationException) {
            call.reject("Handwriting changed", "HANDWRITING_INFERENCE_CANCELLED", null);
        } else {
            android.util.Log.w("FcboardInk", "Recognition failed for " + call.language, error);
            call.reject("Offline handwriting recognition failed: " + error.getMessage(), "HANDWRITING_INFERENCE_FAILED", null);
        }
    }
    private void succeed(Request request, JSObject value) {
        if (closed) { fail(request, new IllegalStateException("Handwriting recognition closed")); return; }
        if (!request.settled.compareAndSet(false, true)) return;
        pending.remove(request);
        request.call.resolve(value);
        drainSoon();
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
        return DigitalInkRecognition.getClient(DigitalInkRecognizerOptions.builder(model)
            .setExecutor(task -> inference.execute(() -> {
                boolean responsive = performance == null || performance.tier == BoardPerformance.Tier.FAST;
                android.os.Process.setThreadPriority(responsive && !pressure
                    ? android.os.Process.THREAD_PRIORITY_DEFAULT : android.os.Process.THREAD_PRIORITY_BACKGROUND);
                task.run();
            })).build());
    }
    private synchronized Task<DigitalInkRecognitionModel> model(String language) throws Exception {
        if (!DigitalInkPacks.supported(language) && !language.equals("zxx-Zsym-x-shapes") && !language.equals("zxx-Zsye-x-emoji")) {
            throw new IllegalArgumentException("This offline handwriting language is not installed");
        }
        Task<DigitalInkRecognitionModel> pendingCheck = modelChecks.get(language);
        if (pendingCheck != null) return pendingCheck;
        initializeSdk.run();
        DigitalInkModels.install(context);
        DigitalInkRecognitionModelIdentifier identifier = DigitalInkRecognitionModelIdentifier.fromLanguageTag(language);
        if (identifier == null) throw new IllegalStateException("Unsupported handwriting model");
        DigitalInkRecognitionModel model = DigitalInkRecognitionModel.builder(identifier).build();
        if (verifiedLanguages.contains(language)) return Tasks.forResult(model);
        long revision = languageRevisions.getOrDefault(language, 0L);
        // ML Kit 18.1 registers all 725 catalog groups on its first process use.
        // On slow storage that exceeds 20s even with all bundled bytes present.
        // Keep the original ink pending while this native background work completes.
        Task<DigitalInkRecognitionModel> check = Tasks.withTimeout(modelDownloaded(model), 90, TimeUnit.SECONDS).continueWithTask(DIRECT, status -> {
            if (!status.isSuccessful()) throw failure(status);
            if (!Boolean.TRUE.equals(status.getResult())) throw new ModelRequiredException(language);
            synchronized (this) {
                if (revision != languageRevisions.getOrDefault(language, 0L)) throw new ModelRequiredException(language);
                verifiedLanguages.add(language);
            }
            return Tasks.forResult(model);
        });
        modelChecks.put(language, check);
        check.addOnCompleteListener(DIRECT, ignored -> modelChecks.remove(language, check));
        return check;
    }

    void prepare(Call call) {
        submitRequest(call, true);
    }

    void recognize(Call call) {
        submitRequest(call, false);
    }

    private void submitRequest(Call call, boolean warm) {
        Request request = new Request(call, warm);
        if (pending.size() >= (request.pen ? 16 : 15)) {
            call.reject("Offline handwriting queue is full; try a smaller selection", "HANDWRITING_INFERENCE_FAILED", null);
            return;
        }
        pending.add(request);
        dispatch(request, () -> readRequest(request));
    }

    private void readRequest(Request request) throws Exception {
        if (request.warm) {
            if (underPressure()) {
                succeed(request, new JSObject().put("prepared", false));
                return;
            }
            waitForModel(request, null, null);
            return;
        }
        if (android.os.SystemClock.uptimeMillis() < boardBusyUntil || !request.pen && penPending()) {
            worker.schedule(() -> dispatch(request, () -> readRequest(request)), 250, TimeUnit.MILLISECONDS);
            return;
        }
        JSObject data = request.call.read();
        JSONArray strokes = data.getJSONArray("strokes");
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
        org.json.JSONObject area = data.optJSONObject("writingArea");
        RecognitionContext recognitionContext = area == null ? null : RecognitionContext.builder()
            .setPreContext("")
            .setWritingArea(new WritingArea((float)area.getDouble("width"), (float)area.getDouble("height"))).build();
        waitForModel(request, ink.build(), recognitionContext);
    }

    private void waitForModel(Request request, Ink ink, RecognitionContext writingArea) throws Exception {
        model(request.language).addOnCompleteListener(DIRECT, result -> dispatch(request, () -> {
            if (!result.isSuccessful()) throw failure(result);
            if (request.warm && (performance == null || performance.tier != BoardPerformance.Tier.FAST)) {
                succeed(request, new JSObject().put("prepared", true));
                return;
            }
            ready.addLast(new Ready(request, result.getResult(), ink, writingArea));
            drain();
        }));
    }

    private boolean underPressure() {
        boolean limited = performance != null && performance.resourcesLimited();
        if (limited && !resourcePressure) clients.trimIdle();
        resourcePressure = limited;
        pressure = limited || android.os.SystemClock.uptimeMillis() < boardBusyUntil;
        return pressure;
    }

    private void drainSoon() {
        if (closed) return;
        try { worker.execute(this::drain); }
        catch (RejectedExecutionException ignored) { /* Closing. */ }
    }

    private boolean penPending() {
        return pending.stream().anyMatch(request -> request.pen && !request.settled.get());
    }

    private Ready nextReady(boolean limited) {
        Ready warmup = null, search = null;
        for (Ready job : ready) {
            if (job.request.pen) return job;
            if (job.request.warm && warmup == null) warmup = job;
            if (!job.request.warm && search == null) search = job;
        }
        // Optional work leaves every slot available until queued pen work has finished.
        if (running != 0 || penPending()) return null;
        return !limited && warmup != null ? warmup : search;
    }

    private void drain() {
        if (closed) return;
        boolean limited = underPressure();
        boolean inputBehind = android.os.SystemClock.uptimeMillis() < boardBusyUntil;
        ready.removeIf(job -> job.request.settled.get());
        while (!inputBehind && running < (limited ? 1 : limit) && !ready.isEmpty()) {
            Ready next = nextReady(limited);
            if (next == null) break;
            ready.remove(next);
            if (android.os.SystemClock.elapsedRealtime() >= next.request.deadline) {
                fail(next.request, new java.util.concurrent.TimeoutException("Offline handwriting timed out"));
                continue;
            }
            start(next);
        }
        if (limited) {
            for (java.util.Iterator<Ready> iterator = ready.iterator(); iterator.hasNext();) {
                Request request = iterator.next().request;
                if (request.warm) {
                    iterator.remove();
                    succeed(request, new JSObject().put("prepared", false));
                }
            }
        }
        if (inputBehind && !ready.isEmpty() && (admissionRetry == null || admissionRetry.isDone())) {
            admissionRetry = worker.schedule(() -> {
                admissionRetry = null;
                drain();
            }, 250, TimeUnit.MILLISECONDS);
        }
    }

    private void start(Ready job) {
        Request request = job.request;
        ModelPool.Lease<DigitalInkRecognizer> lease = null;
        try {
            lease = clients.acquire(request.language, () -> createRecognizer(job.model));
            Ink ink = job.ink;
            if (request.warm) {
                // A real short inference loads model weights while the user starts writing.
                Ink.Stroke stroke = Ink.Stroke.builder()
                    .addPoint(Ink.Point.create(10,10)).addPoint(Ink.Point.create(10,50)).build();
                ink = Ink.builder().addStroke(stroke).build();
            }
            DigitalInkRecognizer client = lease.value();
            Task<RecognitionResult> actual = job.writingArea == null
                ? client.recognize(ink) : client.recognize(ink, job.writingArea);
            running++;
            ModelPool.Lease<DigitalInkRecognizer> acquired = lease;
            actual.addOnCompleteListener(DIRECT, result -> {
                try { acquired.release(result.isSuccessful() && !resourcePressure); }
                finally {
                    if (!closed) {
                        try { worker.execute(() -> { running--; drain(); }); }
                        catch (RejectedExecutionException ignored) { /* Closing. */ }
                    }
                }
            });
            Tasks.withTimeout(actual, 25, TimeUnit.SECONDS).addOnCompleteListener(DIRECT, result -> dispatch(request, () -> {
                if (!result.isSuccessful()) throw failure(result);
                if (request.warm) { succeed(request, new JSObject().put("prepared", true)); return; }
                JSArray candidates = new JSArray();
                for (RecognitionCandidate candidate : result.getResult().getCandidates()) candidates.put(candidate.getText());
                succeed(request, new JSObject().put("candidates", candidates).put("engine", "mlkit-digital-ink-18.1.0"));
            }));
        } catch (Exception | LinkageError error) {
            if (lease != null) lease.release(false);
            fail(request, error);
        }
    }

    @Override public void close() {
        if (closed) return;
        closed = true;
        clients.close();
        if (packs != null) packs.close();
        for (Request request : pending) fail(request, new IllegalStateException("Handwriting recognition closed"));
        worker.shutdown();
        // ML Kit may post a final client cleanup after retirement. Its
        // executor has no permanent worker and releases idle threads itself.
    }
}
