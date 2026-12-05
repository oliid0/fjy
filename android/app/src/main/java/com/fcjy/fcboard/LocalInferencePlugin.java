package com.fcjy.fcboard;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.ParcelFileDescriptor;
import android.os.RemoteException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** A bounded, cancellable IPC bridge. Never loads ONNX in the Activity process. */
@CapacitorPlugin(name = "FcboardLocalInference")
public class LocalInferencePlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<String, Pending> pending = new LinkedHashMap<>();
    private final ExecutorService ipc = Executors.newSingleThreadExecutor(task -> new Thread(() -> {
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
        task.run();
    }, "fcboard-inference-ipc"));
    private Connection connection;
    private Messenger remote;
    private boolean closed;
    private final Runnable idleDisconnect = () -> { if (pending.isEmpty()) disconnect(); };
    private void scheduleDisconnect(){main.removeCallbacks(idleDisconnect);main.postDelayed(idleDisconnect,LocalInferenceService.IDLE_MS);}
    private static final class Pending {
        final PluginCall call;
        final Bundle input;
        final Runnable timeout;
        Runnable outgoing;
        volatile boolean cancelled;
        Pending(PluginCall call, Bundle input, Runnable timeout) {
            this.call = call; this.input = input; this.timeout = timeout;
        }
    }
    private final Messenger reply = new Messenger(new Handler(Looper.getMainLooper(), message -> {
        Bundle result = message.getData();
        if (message.what == LocalInferenceService.INK_PACKS_CHANGED && !closed) {
            com.getcapacitor.PluginHandle plugin = getBridge().getPlugin("FcboardDigitalInk");
            try {
                if (plugin != null) ((DigitalInkPlugin) plugin.getInstance()).packsChanged(new JSObject(result.getString("json", "{}")));
            } catch (org.json.JSONException error) {
                android.util.Log.w("FcboardInk", "Invalid pack update", error);
            }
            return true;
        }
        String id = result.getString("id", "");
        Pending request = pending.remove(id);
        if (request == null) return true;
        main.removeCallbacks(request.timeout);
        try {
            if (result.containsKey("error")) {
                String data = result.getString("json");
                request.call.reject(result.getString("error"), result.getString("code", "NATIVE_INFERENCE_FAILED"),
                    null, data == null ? null : new JSObject(data));
            } else if (result.containsKey("json")) {
                request.call.resolve(new JSObject(result.getString("json")));
            } else {
                JSObject value = new JSObject();
                for (String key : new String[]{"language", "translation"}) {
                    if (result.containsKey(key)) value.put(key, result.getString(key));
                }
                request.call.resolve(value);
            }
        } catch (org.json.JSONException error) {
            request.call.reject("Invalid native inference response", "NATIVE_INFERENCE_FAILED", error);
        }
        if (pending.isEmpty()) scheduleDisconnect();
        return true;
    }));
    private final class Connection implements ServiceConnection {
        private final Context context = getContext().getApplicationContext();
        private boolean bound; // IPC worker
        void bind() {
            try {
                bound = context.bindService(new Intent(context, LocalInferenceService.class), this, Context.BIND_AUTO_CREATE);
                if (bound) return;
            } catch (RuntimeException error) {
                android.util.Log.w("FcboardModels", "Unable to bind model service", error);
            }
            main.post(this::lostIfCurrent);
        }
        void unbind() {
            if (bound) context.unbindService(this);
        }
        void lostIfCurrent() {
            if (connection == this) lost();
        }
        @Override public void onServiceConnected(ComponentName name, IBinder binder) {
            if (closed || connection != this) return;
            remote = new Messenger(binder);
            for (Pending request : pending.values()) send(request);
        }
        @Override public void onServiceDisconnected(ComponentName name) { lostIfCurrent(); }
        @Override public void onBindingDied(ComponentName name) { lostIfCurrent(); }
        @Override public void onNullBinding(ComponentName name) { lostIfCurrent(); }
    }
    @PluginMethod public void infer(PluginCall call) {
        final Bundle input;
        try { input = input(call); }
        catch (Exception error) { call.reject(error.getMessage()); return; }
        main.post(() -> enqueue(call, input));
    }
    @PluginMethod public void releaseTranslation(PluginCall call) {
        main.post(() -> {
            Messenger destination = remote;
            if (destination != null && !closed) {
                ipc.execute(() -> {
                    try { destination.send(Message.obtain(null, LocalInferenceService.TRIM_TRANSLATION)); }
                    catch (RemoteException ignored) { /* Death handled by connection. */ }
                });
            }
            call.resolve();
        });
    }
    void submitSdk(String operation, PluginCall call) {
        String id = call.getString("id", java.util.UUID.randomUUID().toString());
        if (!id.matches("[a-fA-F0-9-]{36}")) {
            call.reject("Invalid handwriting request");
            return;
        }
        Bundle input = new Bundle();
        input.putString("id", id);
        input.putString("sdk", operation);
        input.putString("language", call.getString("language", "zh-Hani-CN"));
        input.putString("tag", call.getString("tag", ""));
        if (operation.equals("translate")) {
            input.putString("text", call.getString("text", ""));
            input.putString("source", call.getString("source", "auto"));
            input.putString("target", call.getString("target", ""));
        }
        main.post(() -> enqueue(call, input));
    }
    private void enqueue(PluginCall call, Bundle input) {
        String id = input.getString("id");
        if (closed || pending.size() >= 16 || pending.containsKey(id)) {
            call.reject("Native inference unavailable or queue full", "NATIVE_INFERENCE_FAILED");
            return;
        }
        Pending request = new Pending(call, input, () -> cancel(id, "Native inference timed out", "NATIVE_INFERENCE_TIMEOUT"));
        main.removeCallbacks(idleDisconnect);
        pending.put(id, request);
        String operation = input.getString("sdk", "");
        long timeout = operation.equals("download") ? 660000 : operation.isEmpty() ? 90000 : 125000;
        main.postDelayed(request.timeout, timeout);
        if (remote != null) send(request);
        else if (connection == null) {
            Connection attempt = new Connection();
            connection = attempt;
            ipc.execute(attempt::bind);
        }
    }
    private static Bundle input(PluginCall call) {
        String id = call.getString("id", "");
        if (!id.matches("[a-fA-F0-9-]{36}")) throw new IllegalArgumentException("Invalid inference ID");
        String text = call.getString("text", ""), source = call.getString("source", ""), target = call.getString("target", "");
        boolean prepare = Boolean.TRUE.equals(call.getBoolean("prepare"));
        if ((!prepare && text.trim().isEmpty()) || text.length() > 4000 ||
            !(source.equals("en") && target.equals("zh") || source.equals("zh") && target.equals("en"))) {
            throw new IllegalArgumentException("Invalid OPUS translation request");
        }
        Bundle data = new Bundle();
        data.putString("id", id);
        data.putString("kind", "translation");
        data.putBoolean("prepare", prepare);
        data.putString("text", text);
        data.putString("source", source);
        data.putString("target", target);
        return data;
    }
    private void send(Pending request) {
        if (request.outgoing != null || remote == null) return;
        Messenger destination = remote;
        Connection owner = connection;
        request.outgoing = () -> {
            if (request.cancelled) return;
            Bundle data = new Bundle(request.input);
            try {
                if ("recognize".equals(data.getString("sdk"))) {
                    byte[] payload = request.call.getData().toString().getBytes(java.nio.charset.StandardCharsets.UTF_8);
                    if (payload.length > LocalInferenceService.MAX_INK_BYTES) throw new java.io.IOException("Handwriting selection is too large");
                    if (payload.length > 48 * 1024) {
                        sendInkFile(destination, data, payload);
                        return;
                    }
                    data.putString("json", new String(payload, java.nio.charset.StandardCharsets.UTF_8));
                }
                send(destination, data);
            } catch (RemoteException error) {
                main.post(owner::lostIfCurrent);
            } catch (java.io.IOException error) {
                main.post(() -> cancel(data.getString("id"), error.getMessage(), "HANDWRITING_INFERENCE_FAILED"));
            }
        };
        ipc.execute(request.outgoing);
    }
    private void send(Messenger destination, Bundle data) throws RemoteException {
        Message message = Message.obtain(null, LocalInferenceService.INFER);
        message.setData(data);
        message.replyTo = reply;
        destination.send(message);
    }
    private void sendInkFile(Messenger destination, Bundle data, byte[] payload) throws java.io.IOException, RemoteException {
        java.io.File temp = java.io.File.createTempFile("pen-ink-", ".json", getContext().getCacheDir());
        try {
            try (java.io.FileOutputStream output = new java.io.FileOutputStream(temp)) {
                output.write(payload);
            }
            try (ParcelFileDescriptor descriptor = ParcelFileDescriptor.open(temp, ParcelFileDescriptor.MODE_READ_ONLY)) {
                data.putParcelable("inkFile", descriptor);
                send(destination, data);
            }
        } finally { temp.delete(); }
    }
    @PluginMethod public void cancel(PluginCall call) {
        String id = call.getString("id", "");
        main.post(() -> { cancel(id, "Inference cancelled", "NATIVE_INFERENCE_CANCELLED"); call.resolve(); });
    }
    private void cancel(String id, String reason, String code) {
        Pending request = pending.remove(id);
        if (request == null) return;
        main.removeCallbacks(request.timeout);
        request.cancelled = true;
        if (remote != null && request.outgoing != null) {
            Messenger destination = remote;
            Message cancel = Message.obtain(null, LocalInferenceService.CANCEL);
            Bundle data = new Bundle();
            data.putString("id", id);
            data.putString("sdk", request.input.getString("sdk"));
            cancel.setData(data);
            ipc.execute(() -> {
                try { destination.send(cancel); }
                catch (RemoteException ignored) { /* Death handled by connection. */ }
            });
        }
        request.call.reject(reason, code);
        if (pending.isEmpty()) scheduleDisconnect();
    }
    private void lost() {
        for (Pending request : pending.values()) {
            main.removeCallbacks(request.timeout);
            request.cancelled = true;
            request.call.reject("Native model process stopped; retry the unchanged ink", "NATIVE_INFERENCE_PROCESS_LOST");
        }
        pending.clear(); disconnect();
    }
    private void disconnect() {
        main.removeCallbacks(idleDisconnect);
        remote = null;
        Connection previous = connection;
        connection = null;
        if (previous != null) ipc.execute(previous::unbind);
    }
    @Override protected void handleOnStop() {
        main.post(() -> {
            Messenger destination = remote;
            if (destination == null || closed) return;
            ipc.execute(() -> {
                try { destination.send(Message.obtain(null, LocalInferenceService.TRIM)); }
                catch (RemoteException ignored) { /* Death handled by connection. */ }
            });
        });
    }
    @Override protected void handleOnDestroy() {
        main.post(() -> {
            closed = true;
            for (String id : pending.keySet().toArray(new String[0])) {
                cancel(id, "Inference closed", "NATIVE_INFERENCE_CANCELLED");
            }
            disconnect();
            ipc.shutdown();
        });
    }
}
