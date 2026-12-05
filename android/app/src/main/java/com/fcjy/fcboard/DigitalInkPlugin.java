package com.fcjy.fcboard;

import android.content.Context;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.UUID;

/** Passes pen trajectories directly to the handwriting background worker. */
@CapacitorPlugin(name = "FcboardDigitalInk")
public final class DigitalInkPlugin extends Plugin {
    private DigitalInkEngine engine;

    @Override public void load() {
        Context context = getContext().getApplicationContext();
        engine = new DigitalInkEngine(context, FcboardApplication.constrainedDevice(context) ? 1 : 2,
            value -> notifyListeners("packsChanged", value),
            () -> androidx.work.WorkManager.getInstance(context));
    }

    private DigitalInkEngine.Call request(PluginCall call, boolean prepare) {
        String id = call.getString("id", UUID.randomUUID().toString());
        return new DigitalInkEngine.Call(id, call.getString("language", "zh-Hani-CN")) {
            @Override JSObject read() throws Exception {
                return prepare ? new JSObject("{\"strokes\":[[[10,10],[10,50]]]}") : call.getData();
            }
            @Override void resolve(JSObject value) { call.resolve(value); }
            @Override void reject(String message, String code, JSObject data) {
                call.reject(message, code, null, data);
            }
        };
    }

    @PluginMethod public void recognize(PluginCall call) { engine.recognize(request(call, false)); }
    @PluginMethod public void prepare(PluginCall call) { engine.recognize(request(call, true)); }
    @PluginMethod public void listPacks(PluginCall call) { engine.listPacks(request(call, false)); }
    @PluginMethod public void downloadPack(PluginCall call) {
        engine.changePack(request(call, false), call.getString("tag", ""), false);
    }
    @PluginMethod public void deletePack(PluginCall call) {
        engine.changePack(request(call, false), call.getString("tag", ""), true);
    }
    @PluginMethod public void cancel(PluginCall call) {
        engine.cancel(call.getString("id", ""));
        call.resolve();
    }

    @Override protected void handleOnDestroy() { engine.close(); }
}
