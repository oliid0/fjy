package com.fcjy.fcboard;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

@CapacitorPlugin(name = "FcboardLocalSpeech")
public class LocalSpeechPlugin extends Plugin {
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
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
                if (!closed && bound != null && session == null)
                    idle = worker.schedule(this::disconnect, ModelPool.IDLE_MS, TimeUnit.MILLISECONDS);
            }
        });
    }
    @PluginMethod public void prepare(PluginCall call) {
        request(call, service -> { service.prepare(); return new JSObject(); });
    }
    @PluginMethod public void start(PluginCall call) {
        request(call, service -> {
            JSObject result = new JSObject(service.start());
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
            try { return new JSObject(service.stop(id)); }
            finally { if (id != null && id.equals(session)) session = null; }
        });
    }
    @Override protected void handleOnDestroy() {
        closed = true;
        worker.execute(this::disconnect);
        worker.shutdown();
    }
}
