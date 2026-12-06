package com.fcjy.fcboard;

import android.app.Service;
import android.content.Intent;
import android.os.*;
import com.getcapacitor.JSObject;

public final class StreamingSpeechService extends Service {
    private HandlerThread thread;
    private final java.util.Map<String, Channel> channels = new java.util.HashMap<>();

    final class Call {
        final JSObject input;
        final Messenger reply;
        final String id;
        Call(JSObject input, Messenger reply, String id) { this.input = input; this.reply = reply; this.id = id; }
        void resolve() { resolve(new JSObject()); }
        void resolve(JSObject result) { deliver(reply, id, result, null); }
        void reject(String reason) { deliver(reply, id, new JSObject(), reason == null ? "Voice request failed" : reason); }
    }
    private void deliver(Messenger reply, String id, JSObject result, String error) {
        Bundle data = new Bundle();
        data.putString("id", id);
        if (error != null) data.putString("error", error);
        try {
            SpeechMessage.put(this, data, result);
            SpeechMessage.send(reply, null, data);
        } catch (Exception failure) { android.util.Log.w("FcboardVoice", "Voice listener unavailable", failure); }
    }
    @Override public void onCreate() {
        super.onCreate();
        thread = new HandlerThread("fcboard-speech-control");
        thread.start();
    }
    private final class Channel {
        private CloudSpeech cloud;
        private DuplexSpeech duplex;
        final Handler handler = new Handler(thread.getLooper(), message -> {
            Bundle data = message.getData();
            Call call;
            try {
                call = new Call(SpeechMessage.read(data), message.replyTo, data.getString("id"));
                String operation = data.getString("method", "");
                if (data.getBoolean("duplex")) {
                    if (duplex == null) {
                        Messenger listener = message.replyTo;
                        duplex = new DuplexSpeech(StreamingSpeechService.this, event -> deliver(listener, "", event, null));
                    }
                    switch (operation) {
                        case "start": duplex.start(call); break;
                        case "send": duplex.send(call); break;
                        case "startMicrophone": duplex.microphone(call, true); break;
                        case "stopMicrophone": duplex.microphone(call, false); break;
                        case "interruptAudio": duplex.interruptAudio(call); break;
                        case "stop": duplex.stop(call); break;
                        default: call.reject("Unknown duplex operation");
                    }
                } else {
                    if (cloud == null) cloud = new CloudSpeech();
                    switch (operation) {
                        case "start": cloud.start(call); break;
                        case "push": cloud.push(call); break;
                        case "stop": cloud.stop(call); break;
                        default: call.reject("Unknown speech operation");
                    }
                }
            } catch (Exception error) { deliver(message.replyTo, data.getString("id"), new JSObject(), error.toString()); }
            return true;
        });
        final Messenger endpoint = new Messenger(handler);
        void close() {
            handler.post(() -> {
                if (duplex != null) duplex.close();
                if (cloud != null) cloud.close();
            });
        }
    }
    @Override public IBinder onBind(Intent intent) {
        Channel channel = new Channel();
        channels.put(intent.getDataString(), channel);
        return channel.endpoint.getBinder();
    }
    @Override public boolean onUnbind(Intent intent) {
        Channel channel = channels.remove(intent.getDataString());
        if (channel != null) channel.close();
        return false;
    }
    @Override public void onDestroy() {
        thread.quitSafely();
        super.onDestroy();
    }
}
