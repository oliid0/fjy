package com.fcjy.fcboard;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

@CapacitorPlugin(name = "FcboardLocalSpeech")
public class LocalSpeechPlugin extends Plugin {
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
    private final ExecutorService fileWorker = Executors.newSingleThreadExecutor(task -> new Thread(() -> {
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
        task.run();
    }, "offline-recording-speech"));
    private WorkerBinding recordingBinding;
    private ILocalSpeech recordingSpeech;
    private String recordingId;
    private WorkerBinding bound;
    private ScheduledFuture<?> idle;
    private String session;
    private volatile boolean closed;

    private ILocalSpeech connect() throws Exception {
        if (bound == null) bound = new WorkerBinding(getContext(), LocalSpeechService.class);
        return ILocalSpeech.Stub.asInterface(bound.await());
    }

    private void disconnect() {
        if (idle != null) idle.cancel(false);
        if (bound != null) bound.close();
        bound = null;
        session = null;
    }

    private interface Operation { JSObject run(ILocalSpeech service) throws Exception; }
    private void request(PluginCall call, Operation operation) {
        if (closed) { call.reject("Speech closed"); return; }
        worker.execute(() -> {
            try {
                if (closed) throw new IllegalStateException("Speech closed");
                if (idle != null) idle.cancel(false);
                call.resolve(operation.run(connect()));
            } catch (Exception error) {
                if (error instanceof android.os.RemoteException || error instanceof java.util.concurrent.TimeoutException || error instanceof java.util.concurrent.ExecutionException)
                    disconnect();
                call.reject("Offline speech failed: " + error.getMessage());
            } finally {
                if (!closed && bound != null && session == null) {
                    boolean paused = Boolean.TRUE.equals(call.getBoolean("discard")) || Boolean.TRUE.equals(call.getBoolean("pause"));
                    long delay = paused ? BilingualSpeech.PAUSED_IDLE_MS : ModelPool.IDLE_MS;
                    idle = worker.schedule(this::disconnect, delay, TimeUnit.MILLISECONDS);
                }
            }
        });
    }
    @PluginMethod public void prepare(PluginCall call) {
        request(call, service -> { service.prepare(); return new JSObject(); });
    }
    @PluginMethod public void start(PluginCall call) {
        request(call, service -> {
            JSObject result = new JSObject(service.start(call.getBoolean("separateSpeakers", false)));
            session = result.getString("session");
            return result;
        });
    }
    @PluginMethod public void push(PluginCall call) {
        request(call, service -> {
            String pcm = call.getString("pcm", "");
            if (pcm.length() > 512000) throw new IllegalArgumentException("Invalid audio segment");
            return new JSObject(service.push(call.getString("session"), Base64.decode(pcm, Base64.DEFAULT),
                call.getInt("sampleRate", 16000)));
        });
    }
    @PluginMethod public void stop(PluginCall call) {
        request(call, service -> {
            String id = call.getString("session");
            try {
                if (Boolean.TRUE.equals(call.getBoolean("discard"))) {
                    service.discard(id);
                    return new JSObject().put("lines", new com.getcapacitor.JSArray());
                }
                return new JSObject(service.stop(id, call.getBoolean("pause", false)));
            }
            finally { if (id != null && id.equals(session)) session = null; }
        });
    }

    @PluginMethod public void releaseIdle(PluginCall call) {
        if (closed) { call.resolve(); return; }
        worker.execute(() -> {
            try {
                if (bound != null && session == null) {
                    ILocalSpeech.Stub.asInterface(bound.await()).releaseIdle();
                    disconnect();
                }
                call.resolve();
            } catch (Exception failure) {
                disconnect();
                call.reject("Offline speech could not be released", failure);
            }
        });
    }

    private void closeRecordingBinding() {
        if (recordingBinding != null) recordingBinding.close();
        recordingBinding = null;
        recordingSpeech = null;
        recordingId = null;
    }

    @PluginMethod public void openRecording(PluginCall call) {
        fileWorker.execute(() -> {
            if (closed || recordingBinding != null) { call.reject("Recording transcription unavailable or already active"); return; }
            String id = call.getString("id");
            if (!RecordingPackage.validId(id)) { call.reject("Invalid recording transcription ID"); return; }
            try {
                recordingBinding = new WorkerBinding(getContext(), LocalSpeechService.class);
                recordingSpeech = ILocalSpeech.Stub.asInterface(recordingBinding.await());
                recordingSpeech.openRecording(call.getString("storedId", ""), call.getString("mime", ""),
                    call.getData().optLong("size", -1), call.getString("playbackId", ""));
                recordingId = id;
                call.resolve();
            } catch (Exception failure) {
                closeRecordingBinding();
                call.reject("Offline recording transcription failed: " + failure.getMessage());
            }
        });
    }

    @PluginMethod public void readRecording(PluginCall call) {
        fileWorker.execute(() -> {
            if (closed || recordingId == null || !recordingId.equals(call.getString("id"))) {
                call.reject("Recording transcription ended");
                return;
            }
            try {
                JSObject batch = new JSObject(recordingSpeech.readRecording());
                if (batch.optBoolean("done")) closeRecordingBinding();
                call.resolve(batch);
            } catch (Exception failure) {
                closeRecordingBinding();
                call.reject("Offline recording transcription failed: " + failure.getMessage());
            }
        });
    }

    @PluginMethod public void closeRecording(PluginCall call) {
        fileWorker.execute(() -> {
            if (recordingId != null && recordingId.equals(call.getString("id"))) closeRecordingBinding();
            call.resolve();
        });
    }

    @Override protected void handleOnDestroy() {
        closed = true;
        worker.execute(this::disconnect);
        worker.shutdown();
        fileWorker.execute(this::closeRecordingBinding);
        fileWorker.shutdown();
    }
}
