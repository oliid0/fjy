package com.fcjy.fcboard;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Ordered geometry worker, independent of both the Android UI and WebView. */
@CapacitorPlugin(name = "FcboardNativeEraser")
public final class NativeEraserPlugin extends Plugin {
    private final ExecutorService worker=Executors.newSingleThreadExecutor(task -> new Thread(() -> {
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
        task.run();
    }, "native-eraser-geometry"));
    private final Map<String,NativeStrokeEraser> scenes=new HashMap<>();
    @PluginMethod public void clip(PluginCall call) {
        worker.execute(()->{
            android.os.Trace.beginSection("NativeEraser.clip");
            try {
                JSObject data=payload(call);
                call.resolve(JSObject.fromJSONObject(new NativeStrokeEraser().clip(
                    data.getJSONObject("stroke"),data.getJSONArray("cuts"))));
            }catch(Exception error){call.reject(error.getMessage(),error);}
            finally{android.os.Trace.endSection();}
        });
    }
    private static JSObject payload(PluginCall call) throws org.json.JSONException {
        return new JSObject(call.getString("payload",""));
    }

    private NativeStrokeEraser applyUpdates(PluginCall call,JSObject data) throws org.json.JSONException {
        String owner = call.getString("owner", "");
        if (owner.isEmpty() || owner.length() > 200) throw new IllegalArgumentException("Invalid native eraser owner");
        org.json.JSONArray updates=data.getJSONArray("updates"), removals=data.getJSONArray("removals");
        NativeStrokeEraser scene = scenes.get(owner);
        if (scene == null) {
            if (scenes.size() >= 4) throw new IllegalStateException("Too many native eraser scenes");
            scene = new NativeStrokeEraser();
            scenes.put(owner, scene);
        }
        scene.synchronize(updates, removals);
        return scene;
    }

    @PluginMethod public void synchronize(PluginCall call) {
        worker.execute(() -> {
            try {
                applyUpdates(call,payload(call));
                call.resolve();
            } catch (Exception error) {
                call.reject(error.getMessage(), error);
            }
        });
    }

    @PluginMethod public void erase(PluginCall call) {
        worker.execute(()->{
            android.os.Trace.beginSection("NativeEraser.erase");
            try {
                JSObject data=payload(call);
                org.json.JSONArray path=data.getJSONArray("path");
                if(path.length()>120001)throw new IllegalArgumentException("Invalid eraser path");
                NativeStrokeEraser scene=applyUpdates(call,data);
                call.resolve(new JSObject().put("patches",scene.erase(path,data.optDouble("width",0d),data.optDouble("height",0d))));
            } catch(Exception error) { call.reject(error.getMessage(),error); }
            finally{android.os.Trace.endSection();}
        });
    }
    @PluginMethod public void release(PluginCall call) { worker.execute(()->{ scenes.remove(call.getString("owner","")); call.resolve(); }); }
    @Override protected void handleOnDestroy() { worker.execute(scenes::clear); worker.shutdown(); }
}
