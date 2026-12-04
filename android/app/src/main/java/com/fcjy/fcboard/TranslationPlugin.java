package com.fcjy.fcboard;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "FcboardTranslation")
public final class TranslationPlugin extends Plugin {
    private LocalInferencePlugin compute() {
        return (LocalInferencePlugin) getBridge().getPlugin("FcboardLocalInference").getInstance();
    }
    @PluginMethod public void translate(PluginCall call) { compute().submitSdk("translate", call); }
    @PluginMethod public void cancel(PluginCall call) { compute().cancel(call); }
}
