package com.fcjy.fcboard;

import android.content.*;
import android.os.*;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import java.util.LinkedHashMap;

abstract class RemoteSpeechPlugin extends Plugin {
    private final boolean duplex;
    private HandlerThread thread;
    private Handler handler;
    private Messenger reply, remote;
    private Connection connection;
    private final LinkedHashMap<String, PluginCall> requests = new LinkedHashMap<>();
    private String active;
    RemoteSpeechPlugin(boolean duplex) { this.duplex = duplex; }
    private boolean closed;
    private void startBridge() {
        thread = new HandlerThread("fcboard-speech-bridge");
        thread.start();
        handler = new Handler(thread.getLooper(), message -> {
            Bundle data = message.getData();
            String id = data.getString("id", "");
            PluginCall call = requests.remove(id);
            try {
                JSObject result = SpeechMessage.read(data);
                if (id.isEmpty()) { notifyListeners("event", result); return true; }
                if (call == null) return true;
                if ("stop".equals(call.getMethodName()) && call.getString("session", "").equals(active)) active = null;
                if (data.containsKey("error")) call.reject(data.getString("error"));
                else {
                    if ("start".equals(call.getMethodName())) active = result.getString("session");
                    call.resolve(result);
                }
            } catch (Exception error) { if (call != null) call.reject(error.toString()); }
            if (active == null && requests.isEmpty()) disconnect();
            return true;
        });
        reply = new Messenger(handler);
    }
    private final class Connection implements ServiceConnection {
        public void onServiceConnected(ComponentName name, IBinder binder) { handler.post(() -> {
            if (connection != this) return;
            remote = new Messenger(binder);
            for (PluginCall call : requests.values().toArray(new PluginCall[0])) send(call);
        }); }
        public void onServiceDisconnected(ComponentName name) { handler.post(() -> {
            if (connection == this) lost();
        }); }
        public void onBindingDied(ComponentName name) { onServiceDisconnected(name); }
        public void onNullBinding(ComponentName name) { onServiceDisconnected(name); }
    }
    synchronized void submit(PluginCall call) {
        if (closed) { call.reject("Voice bridge closed"); return; }
        if (handler == null) startBridge();
        if (!handler.post(() -> {
            if (requests.size() >= 64) { call.reject("Voice control queue full"); return; }
            requests.put(call.getCallbackId(), call);
            try {
                if (remote != null) send(call);
                else if (connection == null) {
                    Connection next = new Connection();
                    Intent intent = new Intent(getContext(), StreamingSpeechService.class)
                        .setData(android.net.Uri.fromParts("fcboard", java.util.UUID.randomUUID().toString(), null));
                    if (getContext().bindService(intent,
                        next, Context.BIND_AUTO_CREATE)) connection = next;
                    else lost();
                }
            } catch (RuntimeException error) { lost(); }
        })) call.reject("Voice bridge closed");
    }
    private void send(PluginCall call) {
        Bundle data = new Bundle();
        data.putString("id", call.getCallbackId());
        data.putString("method", call.getMethodName());
        data.putBoolean("duplex", duplex);
        try {
            SpeechMessage.put(getContext(), data, call.getData());
            SpeechMessage.send(remote, reply, data);
        } catch (Exception error) { lost(); }
    }
    private void lost() {
        if (duplex && active != null) notifyListeners("event", new JSObject().put("session", active)
            .put("event", new JSObject().put("type", "error").put("message", "Voice process stopped")));
        for (PluginCall call : requests.values()) call.reject("Voice process stopped");
        requests.clear();
        active = null;
        disconnect();
    }
    private void disconnect() {
        if (connection != null) getContext().unbindService(connection);
        connection = null;
        remote = null;
    }
    @Override protected synchronized void handleOnDestroy() {
        closed = true;
        if (handler != null) handler.post(() -> { lost(); thread.quitSafely(); });
    }
}
