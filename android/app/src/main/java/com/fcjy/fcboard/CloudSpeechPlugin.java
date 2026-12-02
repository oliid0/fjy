package com.fcjy.fcboard;

import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "FcboardCloudSpeech")
public class CloudSpeechPlugin extends RemoteSpeechPlugin {
    public CloudSpeechPlugin() { super(false); }
    @PluginMethod public void start(PluginCall call) { submit(call); }
    @PluginMethod public void stop(PluginCall call) { submit(call); }
    @PluginMethod public void push(PluginCall call) { submit(call); }
}
