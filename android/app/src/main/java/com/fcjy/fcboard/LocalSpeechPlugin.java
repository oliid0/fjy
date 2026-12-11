package com.fcjy.fcboard;

import android.Manifest;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayOutputStream;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

@CapacitorPlugin(name = "FcboardLocalSpeech", permissions = {
    @Permission(alias = "microphone", strings = Manifest.permission.RECORD_AUDIO)
})
public class LocalSpeechPlugin extends Plugin {
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
    private final java.util.concurrent.ExecutorService microphoneWorker = Executors.newSingleThreadExecutor(
        task -> new Thread(task, "fcboard-microphone-control"));
    private WorkerBinding bound;
    private ScheduledFuture<?> idle;
    private String session;
    private volatile boolean closed;
    private RecordingAudio microphone;
    private volatile String microphoneId;

    private ILocalSpeech connect() throws Exception {
        if (FcboardApplication.constrainedDevice(getContext())) {
            throw new IllegalStateException("Use cloud speech on this device");
        }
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
    @PluginMethod public void startMicrophone(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) microphonePermission(call);
        else requestPermissionForAlias("microphone", call, "microphonePermission");
    }

    @PermissionCallback private void microphonePermission(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("Microphone permission is required");
            return;
        }
        microphoneWorker.execute(() -> {
            String id = call.getString("id", "");
            if (closed || id.isEmpty() || microphone != null) {
                call.reject("Microphone is already in use");
                return;
            }
            ByteArrayOutputStream buffered = new ByteArrayOutputStream(3840);
            try {
                microphoneId = id;
                microphone = new RecordingAudio(getContext(), android.media.MediaRecorder.AudioSource.VOICE_RECOGNITION, null, pcm -> {
                    buffered.write(pcm, 0, pcm.length);
                    if (buffered.size() < 3200) return;
                    String data = Base64.encodeToString(buffered.toByteArray(), Base64.NO_WRAP);
                    buffered.reset();
                    microphoneEvent(id, new JSObject().put("pcm", data).put("rate", RecordingAudio.RATE));
                }, error -> microphoneEvent(id, new JSObject().put("error", error.getMessage())));
                call.resolve();
            } catch (Exception failed) {
                microphoneId = null;
                call.reject("Offline microphone could not start", failed);
            }
        });
    }

    private void microphoneEvent(String id, JSObject event) {
        getActivity().runOnUiThread(() -> {
            if (id.equals(microphoneId)) notifyListeners("localMicrophone", event.put("id", id));
        });
    }

    @PluginMethod public void stopMicrophone(PluginCall call) {
        if(closed){call.resolve();return;}
        microphoneWorker.execute(() -> {
            try {
                if (microphoneId != null && microphoneId.equals(call.getString("id"))) closeMicrophone();
                call.resolve();
            } catch (RuntimeException failure) { call.reject("Offline microphone could not stop",failure); }
        });
    }

    private void closeMicrophone() {
        microphoneId = null;
        RecordingAudio input = microphone;
        microphone = null;
        if (input != null) input.close();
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

    @Override protected void handleOnDestroy() {
        closed = true;
        microphoneWorker.execute(this::closeMicrophone);
        microphoneWorker.shutdown();
        worker.execute(this::disconnect);
        worker.shutdown();
    }
}
