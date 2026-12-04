package com.fcjy.fcboard;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** The handwriting SDK only runs inside the private compute service. */
@CapacitorPlugin(name = "FcboardDigitalInk")
public final class DigitalInkPlugin extends Plugin {
    private LocalInferencePlugin compute() {
        return (LocalInferencePlugin) getBridge().getPlugin("FcboardLocalInference").getInstance();
    }
    @PluginMethod public void recognize(PluginCall call) { compute().submitSdk("recognize", call); }
    @PluginMethod public void prepare(PluginCall call) { compute().submitSdk("prepare", call); }
    @PluginMethod public void listPacks(PluginCall call) { compute().submitSdk("list", call); }
    @PluginMethod public void downloadPack(PluginCall call) { compute().submitSdk("download", call); }
    @PluginMethod public void deletePack(PluginCall call) { compute().submitSdk("delete", call); }
    @PluginMethod public void cancel(PluginCall call) { compute().cancel(call); }

    void packsChanged(JSObject value) { notifyListeners("packsChanged", value); }
}
