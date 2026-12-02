package com.fcjy.fcboard;

import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "FcboardDuplexSpeech")
public class DuplexSpeechPlugin extends RemoteSpeechPlugin {
    public DuplexSpeechPlugin() { super(true); }
    @PluginMethod public void start(PluginCall call) { submit(call); }
    @PluginMethod public void stop(PluginCall call) { submit(call); }
    @PluginMethod public void interruptAudio(PluginCall call) { submit(call); }
    @PluginMethod public void send(PluginCall call) { submit(call); }
}
