package com.fcjy.fcboard;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Exchanges board state and action IDs. Android owns the toolbar views. */
@CapacitorPlugin(name = "FcboardNativeToolbar")
public final class NativeToolbarPlugin extends Plugin {
    private final java.util.ArrayDeque<JSObject> pending = new java.util.ArrayDeque<>();
    private boolean presented;
    private MainActivity activity() { return (MainActivity)getActivity(); }

    @Override public void load() {
        activity().setToolbarPlugin(this);
    }

    @PluginMethod public void synchronize(PluginCall call) {
        activity().runOnUiThread(() -> {
            activity().boardToolbar().synchronize(call.getData());
            call.resolve();
        });
    }

    void action(String id, float scroll) {
        JSObject event = new JSObject().put("id", id).put("scroll", scroll);
        if (presented) notifyListeners("action", event);
        else if (pending.size() < 32) pending.add(event);
    }

    @PluginMethod public void activate(PluginCall call) {
        activity().runOnUiThread(() -> {
            presented = true;
            while (!pending.isEmpty()) notifyListeners("action", pending.remove());
            call.resolve();
        });
    }

    @Override protected void handleOnDestroy() {
        pending.clear();
        activity().setToolbarPlugin(null);
    }
}
