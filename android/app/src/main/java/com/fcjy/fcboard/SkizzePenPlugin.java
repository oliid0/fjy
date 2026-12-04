package com.fcjy.fcboard;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "FcboardSkizzePen")
public class SkizzePenPlugin extends Plugin {
    private BoardInputClient input;
    @Override public void load() {
        input = ((MainActivity)getActivity()).boardInput();
        input.setPenListener(event -> notifyListeners("input", event));
    }
    @PluginMethod public void connect(PluginCall call) {
        getActivity().runOnUiThread(() -> call.resolve(input.penSnapshot()));
    }
    @Override protected void handleOnDestroy() {
        input.setPenListener(null);
    }
}
