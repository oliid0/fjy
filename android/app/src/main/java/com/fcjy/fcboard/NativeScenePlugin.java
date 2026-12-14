package com.fcjy.fcboard;

import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.*;
import java.util.concurrent.*;

/** Scene raster work never runs on the Android input/UI thread. The retained
 * layer is below WebView so existing handles, text editing and UI keep order. */
@CapacitorPlugin(name="FcboardNativeScene")
public final class NativeScenePlugin extends Plugin {
    private static final long FIRST_FRAME_TIMEOUT_MS = 3500;
    private static final class Entry {
        NativeSceneView view;
        volatile long epoch;
        long revision;
        volatile boolean retired;
        boolean canonical, reported, presented;
        Runnable abortFirstFrame;
        PluginCall firstFrame;
    }
    private final Handler main = new Handler(Looper.getMainLooper());
    private static final class State {
        final NativeScene scene;
        final long epoch;
        State(long epoch, android.content.res.AssetManager assets) {
            this.epoch = epoch;
            scene = new NativeScene(assets);
        }
    }
    private FrameLayout layer;
    private NativeSceneView preparedSurface;
    private volatile boolean closed;
    private final Map<String,Entry> entries=new HashMap<>();
    private final Map<String,Long> epochs=new HashMap<>();
    private final Map<String,State> states=new HashMap<>();
    private final ExecutorService worker=Executors.newSingleThreadExecutor(task -> new Thread(() -> {
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
        task.run();
    }, "native-scene-raster"));
    @Override public void load() {
        MainActivity activity = (MainActivity)getActivity();
        activity.setNativeScene(this);
        layer = activity.sceneLayer();
        preparedSurface = activity.openingScene();
    }
    private Entry entry(String owner){
        Entry entry=entries.get(owner);
        if(entry==null){
            if(entries.size()>=5)throw new IllegalStateException("Too many native scenes");
            entry = new Entry();
            if (preparedSurface == null) {
                entry.view = new NativeSceneView(getActivity(), inkWork());
                layer.addView(entry.view);
            } else {
                entry.view = preparedSurface;
                preparedSurface = null;
            }
            entries.put(owner, entry);
        }
        return entry;
    }
    private ScheduledExecutorService inkWork(){return ((MainActivity)getActivity()).inkWork;}
    private void finishFirstFrame(Entry entry, String error, String code) {
        PluginCall call = entry.firstFrame;
        if (call == null) return;
        main.removeCallbacks(entry.abortFirstFrame);
        entry.firstFrame = null;
        entry.abortFirstFrame = null;
        if (error == null) call.resolve();
        else call.reject(error, code);
    }
    void setInput(String owner,NativeInkView input,FrameLayout.LayoutParams bounds){
        if(closed)throw new IllegalStateException("Native scene closed");
        Entry entry=entry(owner);
        inkWork().execute(()->{if(!entry.retired){entry.view.setInput(input);input.setDisplay(entry.view);}});
        ViewGroup.LayoutParams old=entry.view.getLayoutParams();
        if(!(old instanceof FrameLayout.LayoutParams)||old.width!=bounds.width||old.height!=bounds.height||((FrameLayout.LayoutParams)old).leftMargin!=bounds.leftMargin||((FrameLayout.LayoutParams)old).topMargin!=bounds.topMargin)
            entry.view.setLayoutParams(new FrameLayout.LayoutParams(bounds));
    }
    void removeInput(String owner,NativeInkView input){
        Entry entry=entries.get(owner);
        inkWork().execute(()->{input.setDisplay(null);if(entry!=null&&entry.view.hasInput(input))entry.view.setInput(null);});
        if(entry!=null&&!entry.canonical){entry.retired=true;entries.remove(owner);layer.removeView(entry.view);}
    }
    @PluginMethod public void synchronize(PluginCall call){
        getActivity().runOnUiThread(()->{
            try{
                if(closed){call.reject("Native scene closed");return;}
                String owner=call.getString("owner","");long epoch=call.getData().getLong("epoch"),revision=call.getData().getLong("revision");
                if(owner.isEmpty()||owner.length()>200)throw new IllegalArgumentException("Invalid native scene owner");
                if(epoch<epochs.getOrDefault(owner,Long.MIN_VALUE)){call.resolve();return;}
                epochs.put(owner,epoch);
                Entry entry=entry(owner);entry.canonical=true;
                if(epoch==entry.epoch&&revision<=entry.revision){call.resolve();return;}
                entry.epoch=epoch;entry.revision=revision;
                float viewport=call.getFloat("viewportWidth",0f),x=call.getFloat("x",0f),y=call.getFloat("y",0f),width=call.getFloat("width",0f),height=call.getFloat("height",0f);
                if(!Float.isFinite(viewport+x+y+width+height)||viewport<=0||width<=0||height<=0)throw new IllegalArgumentException("Invalid native scene viewport");
                float scale=getBridge().getWebView().getWidth()/viewport;if(!(scale>0))throw new IllegalStateException("Native viewport unavailable");
                int[] web=new int[2],origin=new int[2];getBridge().getWebView().getLocationInWindow(web);layer.getLocationInWindow(origin);
                FrameLayout.LayoutParams bounds=new FrameLayout.LayoutParams(Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale)));
                bounds.leftMargin=Math.round(web[0]-origin[0]+x*scale);bounds.topMargin=Math.round(web[1]-origin[1]+y*scale);
                ViewGroup.LayoutParams old=entry.view.getLayoutParams();
                if(!(old instanceof FrameLayout.LayoutParams)||old.width!=bounds.width||old.height!=bounds.height||((FrameLayout.LayoutParams)old).leftMargin!=bounds.leftMargin||((FrameLayout.LayoutParams)old).topMargin!=bounds.topMargin)entry.view.setLayoutParams(bounds);
                Entry target=entry;
                boolean waitForFirstFrame = !entry.presented || call.getBoolean("waitForPresentation", false);
                if (waitForFirstFrame) {
                    finishFirstFrame(entry, "Native scene restarted", null);
                    entry.firstFrame = call;
                    entry.abortFirstFrame = () -> finishFirstFrame(target,
                        "Native whiteboard surface did not present a frame", "NATIVE_SCENE_FIRST_FRAME_TIMEOUT");
                    if (!entry.presented) main.postDelayed(entry.abortFirstFrame, FIRST_FRAME_TIMEOUT_MS);
                }
                worker.execute(()->{
                    try {
                        JSObject data=call.getData();
                        JSObject payload=new JSObject(call.getString("payload",""));
                        org.json.JSONArray updates=payload.getJSONArray("nodes");
                        data.put("nodes",updates);
                        if (payload.has("background")) data.put("background", payload.getString("background"));
                        if (payload.has("backgroundPattern")) data.put("backgroundPattern", payload.getJSONObject("backgroundPattern"));
                        if(closed)return;
                        inkWork().execute(()->collectScene(target,owner,epoch,scale,call,data,updates,waitForFirstFrame));
                    } catch(Exception error){sceneError(target,call,waitForFirstFrame,error);}
                });
            }catch(Exception error){call.reject(error.getMessage(),error);}
        });
    }
    private void sceneError(Entry target,PluginCall call,boolean first,Exception error) {
        String message="Native scene unavailable: "+error.getMessage();
        if(first)main.post(()->{
            if(target.firstFrame==call)finishFirstFrame(target,message,null);
        });
        else call.reject(message,error);
    }

    private void collectScene(Entry target,String owner,long epoch,float scale,PluginCall call,
            JSObject data,org.json.JSONArray updates,boolean first) {
        if(closed||target.retired||target.epoch!=epoch){if(!first)call.resolve();return;}
        long received=target.view.sequence();
        List<NativeScene.Cut> eraseSamples=target.view.erasureSamples(data.optLong("eraseThrough",0));
        Map<String,Map<Long,android.graphics.Bitmap>> masks=new HashMap<>();
        NativeInkView input=target.view.input();
        if(input!=null)for(int i=0;i<updates.length();i++){
            org.json.JSONObject update=updates.optJSONObject(i);
            if(update==null||!update.has("inkBirth"))continue;
            String id=update.optString("id");
            Map<Long,android.graphics.Bitmap> stroke=input.finishedMasks(id);
            if(stroke!=null)masks.put(id,stroke);
        }
        worker.execute(()->{
            android.os.Trace.beginSection(data.optBoolean("reset")
                ? "NativeScene.reset" : "NativeScene.synchronize");
            try{
                if(closed||target.retired||target.epoch!=epoch){if(!first)call.resolve();return;}
                State state=states.get(owner);
                if (state == null || state.epoch != epoch) {
                    state = new State(epoch, getContext().getAssets());
                    states.put(owner, state);
                }
                NativeScene.Frame frame=state.scene.synchronize(data,scale,received,eraseSamples,masks);
                // Once the surface has presented, measure surface stalls separately
                // from decoding and rasterizing a dense replacement page.
                if (first) main.post(() -> {
                    if (target.firstFrame == call && target.presented) {
                        main.postDelayed(target.abortFirstFrame, FIRST_FRAME_TIMEOUT_MS);
                    }
                });
                if(!closed)inkWork().execute(()->{
                    if(!closed&&!target.retired&&target.epoch==epoch){
                        target.view.apply(frame, first ? () -> {
                            if (closed || target.retired || target.epoch != epoch || target.firstFrame != call) return;
                            target.presented = true;
                            finishFirstFrame(target, null, null);
                        } : null);
                        if(!target.reported){target.reported=true;MainActivity.startup("scene.installed");}
                    }
                    if(!first)call.resolve();
                });
            }catch(Exception error){sceneError(target,call,first,error);}
            finally{android.os.Trace.endSection();}
        });
    }

    @PluginMethod public void remove(PluginCall call){
        getActivity().runOnUiThread(()->{
            if(closed){call.resolve();return;}
            String owner=call.getString("owner","");long epoch=call.getData().optLong("epoch",Long.MAX_VALUE);
            if(epoch<epochs.getOrDefault(owner,Long.MIN_VALUE)){call.resolve();return;}
            epochs.put(owner,epoch);
            Entry old = entries.remove(owner);
            if (old != null) {
                old.retired = true;
                finishFirstFrame(old, "Native scene removed", null);
                layer.removeView(old.view);
            }
            inkWork().execute(()->worker.execute(()->{State state=states.get(owner);if(state!=null&&state.epoch<=epoch)states.remove(owner);call.resolve();}));
        });
    }
    @Override protected void handleOnDestroy(){
        if(closed)return;closed=true;
        ((MainActivity)getActivity()).setNativeScene(null);
        entries.values().forEach(entry -> finishFirstFrame(entry, "Native scene closed", null));
        entries.clear();epochs.clear();
        preparedSurface = null;
        inkWork().execute(()->{worker.execute(states::clear);worker.shutdown();});
        if (layer != null && layer.getParent() instanceof ViewGroup) {
            ((ViewGroup) layer.getParent()).removeView(layer);
        }
        layer = null;
    }
}
