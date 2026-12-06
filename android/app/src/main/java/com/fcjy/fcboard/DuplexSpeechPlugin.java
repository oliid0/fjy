package com.fcjy.fcboard;

import com.getcapacitor.PluginCall;
import android.Manifest;
import com.getcapacitor.PermissionState;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(name = "FcboardDuplexSpeech", permissions = {
    @Permission(alias = "microphone", strings = Manifest.permission.RECORD_AUDIO)
})
public class DuplexSpeechPlugin extends RemoteSpeechPlugin {
    public DuplexSpeechPlugin() { super(true); }
    @PluginMethod public void start(PluginCall call) { submit(call); }
    @PluginMethod public void stop(PluginCall call) { submit(call); }
    @PluginMethod public void interruptAudio(PluginCall call) { submit(call); }
    @PluginMethod public void send(PluginCall call) { submit(call); }
    @PluginMethod public void startMicrophone(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) submit(call);
        else requestPermissionForAlias("microphone", call, "microphonePermission");
    }
    @PermissionCallback private void microphonePermission(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) submit(call);
        else call.reject("Microphone permission is required");
    }
    @PluginMethod public void stopMicrophone(PluginCall call) { submit(call); }
}
