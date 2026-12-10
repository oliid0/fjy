package com.fcjy.fcboard;

import android.graphics.RectF;
import android.view.ViewGroup;
import android.view.MotionEvent;
import android.view.InputDevice;
import android.widget.FrameLayout;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;

@CapacitorPlugin(name = "FcboardNativeInk")
public class NativeInkPlugin extends Plugin {
    private FrameLayout layer;
    private FrameLayout overlay;
    private NativeStraightedges straightedges;
    private final Map<String, StraightedgeInput> straightedgeInputs = new HashMap<>();
    private final java.util.concurrent.ExecutorService publisher = java.util.concurrent.Executors.newSingleThreadExecutor(runnable -> new Thread(runnable, "native-ink-events"));
    private final Map<String, NativeInkView> surfaces = new HashMap<>();
    private final Map<NativeInkView, RectF> inputBounds = new HashMap<>();
    private final NativeInputRouter inputRouter = new NativeInputRouter(inputBounds,
        (event, pointer) -> activity().onNativeToolbar(event, pointer)
            || (straightedges != null && straightedges.contains(event, pointer)));
    private final Map<String, Boolean> shortcutSurfaces = new HashMap<>();
    private final int[] inputOrigin = new int[2];
    // Locks are owned by the device worker. Only its published snapshot and the
    // interrupted gesture tails are used in the native motion hot path.
    private int[] lockedDevices = new int[0];
    private PanelTouchLockView panelTouchLock;
    private static final class StraightedgeInput {
        final boolean enabled, palmEnabled;
        final float palm;
        final List<RectF> blocked;
        StraightedgeInput(PluginCall call, List<RectF> bounds) {
            enabled = call.getBoolean("straightedgeEnabled", false);
            palmEnabled = call.getBoolean("palmEnabled", false);
            palm = call.getFloat("palm", 36f);
            int count = Math.max(0, call.getInt("straightedgeBlockedCount", 0));
            blocked = bounds.subList(0, Math.min(count, bounds.size()));
        }
    }
    private final android.util.SparseBooleanArray interrupted = new android.util.SparseBooleanArray();
    private MainActivity activity() { return (MainActivity)getActivity(); }
    private java.util.concurrent.ScheduledExecutorService work(){return activity().inkWork;}
    @Override public void load() {
        activity().setInkInput(this);
        activity().boardInput().setInkListeners(this::shortcut, this::applyLocks, this::removedDevice);
    }
    /** Route the real event before ViewGroup can cancel another device's stream. */
    boolean dispatchInput(MotionEvent event,java.util.function.Consumer<MotionEvent> forward) {
        if (event.getActionMasked() == MotionEvent.ACTION_DOWN || event.getActionMasked() == MotionEvent.ACTION_POINTER_DOWN) {
            // Insets/fullscreen can move the laid-out view without changing its
            // DOM bounds. Dispatch coordinates are relative to the window.
            for (Map.Entry<NativeInkView, RectF> entry : inputBounds.entrySet()) {
                NativeInkView view = entry.getKey();
                if (!view.isLaidOut() || view.isLayoutRequested()) continue;
                view.getLocationInWindow(inputOrigin);
                entry.getValue().set(inputOrigin[0], inputOrigin[1],
                    inputOrigin[0] + view.getWidth(), inputOrigin[1] + view.getHeight());
            }
        }
        return inputRouter.dispatch(event,forward);
    }

    boolean blocksPointer(MotionEvent event) {
        if (!event.isFromSource(InputDevice.SOURCE_CLASS_POINTER)) return false;
        int id = event.getDeviceId();
        if (java.util.Arrays.binarySearch(lockedDevices, id) >= 0) return true;
        if (!interrupted.get(id)) return false;
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
            interrupted.delete(id);
        }
        return action != MotionEvent.ACTION_DOWN;
    }
    private void removedDevice(int id) {
        interrupted.delete(id);
        inputRouter.cancelDevice(id);
        if (straightedges != null) straightedges.cancel(id);
        activity().cancelPanelWindowTouch(id);
    }
    private void applyLocks(boolean locked, int[] next) {
        int[] previous = lockedDevices;
        lockedDevices = next;
        for (int id : next) {
            if (java.util.Arrays.binarySearch(previous, id) >= 0) continue;
            interrupted.put(id, true);
            inputRouter.cancelDevice(id);
            if (straightedges != null) straightedges.cancel(id);
            activity().cancelPanelWindowTouch(id);
        }
        if (locked && panelTouchLock == null) {
            panelTouchLock = new PanelTouchLockView(getContext());
            overlay().addView(panelTouchLock);
            androidx.core.view.ViewCompat.requestApplyInsets(panelTouchLock);
        }
        if (panelTouchLock != null) panelTouchLock.setLocked(locked);
    }
    private void shortcut(String action) {
        for (Map.Entry<String, Boolean> surface : shortcutSurfaces.entrySet()) {
            if (surface.getValue()) {
                notifyListeners("shortcut", new JSObject().put("owner", surface.getKey()).put("action", action));
                return;
            }
        }
    }
    private void refreshShortcuts() {
        activity().boardInput().setShortcuts(shortcutSurfaces.containsValue(true));
    }
    private void layer() {
        if (layer != null) return;
        layer = new FrameLayout(getActivity());
        ViewGroup parent=(ViewGroup)getBridge().getWebView().getParent();
        parent.addView(layer,parent.indexOfChild(getBridge().getWebView()),new ViewGroup.LayoutParams(-1,-1));
    }
    private FrameLayout overlay() {
        if (overlay == null) {
            overlay = new FrameLayout(getActivity());
            ViewGroup parent = (ViewGroup) getBridge().getWebView().getParent();
            parent.addView(overlay, parent.indexOfChild(getBridge().getWebView()) + 1,
                new ViewGroup.LayoutParams(-1, -1));
        }
        return overlay;
    }
    private NativeInkView openingInk;
    private String openingOwner;
    private final List<JSObject> openingEvents = new ArrayList<>();
    // Access the contact buffer only on the publisher executor.
    private boolean openingPublished;
    private String publishedOpeningOwner;

    void prepareOpeningPage(org.json.JSONObject profile, Runnable presented) {
        if (openingInk != null) return;
        layer();
        NativeInkView view = new NativeInkView(getActivity(), this::openingContact, publisher, work());
        openingInk = view;
        view.setRoutedInput();
        view.requirePresentedScene(true);
        layer.addView(view, new FrameLayout.LayoutParams(-1, -1));
        inputBounds.put(view, new RectF());
        NativeSceneView scene = activity().openingScene();
        scene.whenPresented(presented);
        float scale = getContext().getResources().getDisplayMetrics().density;
        work().execute(() -> {
            view.setDisplay(scene);
            view.setRetainedScene(() -> scene, true);
            scene.setInput(view);
            view.setMultiStroke(profile.optBoolean("multiStroke", true));
            view.configure(NativeBoardStartup.CONTACT_TOKEN, true, 0, 0, scale,
                (float)profile.optDouble("penWidth", 4), (float)profile.optDouble("unit", 1),
                (float)profile.optDouble("opacity", 1), profile.optString("color", "#1e1e1e"),
                profile.optBoolean("dashed"), 36, java.util.Collections.emptyList(),
                profile.optJSONObject("thick"), (float)profile.optDouble("thickThreshold", 0),
                "pen", false, 60, profile.optJSONObject("appearance"));
            NativeScene.Frame blank = new NativeScene.Frame();
            blank.backgroundChanged = true;
            blank.backgroundColor = NativeBoardStartup.background(profile);
            scene.apply(blank);
        });
    }

    private void openingContact(JSObject event) {
        if (!openingPublished) openingEvents.add(event);
        else notifyListeners("contact", event.put("owner", publishedOpeningOwner));
    }

    private void publishOpeningContacts(String owner, Runnable complete) {
        publisher.execute(() -> {
            if (!openingPublished && !owner.isEmpty()) {
                publishedOpeningOwner = owner;
                openingPublished = true;
                for (JSObject event : openingEvents) notifyListeners("contact", event.put("owner", owner));
                openingEvents.clear();
            }
            activity().runOnUiThread(complete);
        });
    }

    private final java.util.ArrayDeque<Runnable> openingConfigurations = new java.util.ArrayDeque<>();

    private void configureOpeningView(NativeInkView view, Runnable configure) {
        openingConfigurations.add(configure);
        if (openingConfigurations.size() == 1) drainOpeningConfigurations(view);
    }

    private void drainOpeningConfigurations(NativeInkView view) {
        if (view.hasOpenOpeningContact()) {
            if (!getActivity().isDestroyed()) {
                work().schedule(() -> drainOpeningConfigurations(view), 12, java.util.concurrent.TimeUnit.MILLISECONDS);
            }
            return;
        }
        while (!openingConfigurations.isEmpty()) openingConfigurations.remove().run();
    }

    @PluginMethod public void configure(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                String owner = call.getString("owner", ""), token = call.getString("token", "");
                if (owner.isEmpty() || owner.length() > 200 || token.length() > 10000) throw new IllegalArgumentException("Invalid native pen owner");
                double x = call.getDouble("x", Double.NaN), y = call.getDouble("y", Double.NaN), width = call.getDouble("width", Double.NaN), height = call.getDouble("height", Double.NaN), viewport = call.getDouble("viewportWidth", Double.NaN), penWidth = call.getDouble("penWidth", 4.0), opacity = call.getDouble("opacity", 1.0);
                if (!Double.isFinite(x + y + width + height + viewport + penWidth + opacity) || width <= 0 || height <= 0 || viewport <= 0 || viewport > 20000 || penWidth <= 0 || penWidth > 200 || opacity < 0 || opacity > 1) throw new IllegalArgumentException("Invalid native pen bounds");
                layer(); NativeInkView view = surfaces.get(owner);
                if (view == null) {
                    if (surfaces.size() >= 5) throw new IllegalStateException("Too many native pen surfaces");
                    if (openingInk != null && openingOwner == null && !call.getBoolean("overlayPreview", false)) {
                        view = openingInk;
                        openingOwner = owner;
                    } else {
                        view = new NativeInkView(getActivity(), event -> { event.put("owner", owner); notifyListeners("contact", event); }, publisher, work());
                        view.setRoutedInput();
                        layer.addView(view);
                    }
                    surfaces.put(owner, view);
                }
                float scale = getBridge().getWebView().getWidth() / (float)viewport;
                if (!(scale > 0)) throw new IllegalStateException("Whiteboard viewport is not ready");
                List<RectF> blocked = readBounds(call.getArray("blocked"));
                boolean overlayPreview = call.getBoolean("overlayPreview", false);
                view.requirePresentedScene(!overlayPreview);
                FrameLayout inputLayer = overlayPreview ? overlay() : layer;
                boolean movedLayer=view.getParent()!=inputLayer;
                if (view.getParent() != inputLayer) {
                    detach(view);
                    inputLayer.addView(view);
                }
                boolean shortcuts = call.getBoolean("shortcutsEnabled", false);
                Boolean previousShortcuts = shortcutSurfaces.put(owner, shortcuts);
                if (previousShortcuts == null || previousShortcuts != shortcuts) refreshShortcuts();
                int[] web = new int[2], origin = new int[2]; getBridge().getWebView().getLocationInWindow(web); inputLayer.getLocationInWindow(origin);
                FrameLayout.LayoutParams bounds = new FrameLayout.LayoutParams(Math.max(1, Math.round((float)width * scale)), Math.max(1, Math.round((float)height * scale)));
                bounds.leftMargin = Math.round(web[0] - origin[0] + (float)x * scale); bounds.topMargin = Math.round(web[1] - origin[1] + (float)y * scale);
                inputBounds.put(view, new RectF(web[0] + (float)x * scale, web[1] + (float)y * scale,
                    web[0] + ((float)x + (float)width) * scale, web[1] + ((float)y + (float)height) * scale));
                straightedgeInputs.put(owner, new StraightedgeInput(call, blocked));
                if (straightedges != null && straightedges.owner().equals(owner)) configureStraightedge();
                ViewGroup.LayoutParams old = view.getLayoutParams();
                if (!(old instanceof FrameLayout.LayoutParams) || old.width != bounds.width || old.height != bounds.height || ((FrameLayout.LayoutParams)old).leftMargin != bounds.leftMargin || ((FrameLayout.LayoutParams)old).topMargin != bounds.topMargin) view.setLayoutParams(bounds);
                NativeInkView target=view;
                if (!overlayPreview) activity().setInkSurface(owner,view,bounds);
                org.json.JSONObject profile = call.getObject("openingProfile");
                if (profile != null) activity().nativeStartup().saveProfile(profile);
                Runnable configure = () -> {
                    try{
                        target.setOverlayPreview(overlayPreview);
                        target.setInputSpace(call.getString("inputSpace", ""));
                        target.setSelection(call.getArray("selectionBounds"),call.getString("selectionKey",""),call.getFloat("selectionMinScale",.1f),call.getBoolean("selectionResize",true));
                        target.setPersistent(call.getBoolean("persistent",false));
                        target.setMultiStroke(call.getBoolean("multiStroke",true));
                        target.setRetainedScene(target::displayScene,!"object".equals(call.getString("eraserMode","stroke")));
                        target.configure(token,call.getBoolean("enabled",false),(float)x,(float)y,scale,(float)penWidth,call.getFloat("unit",1f),(float)opacity,
                            call.getString("color","#000000"),call.getBoolean("dashed",false),call.getFloat("palm",36f),blocked,call.getObject("thick"),call.getFloat("thickThreshold",0f),
                            call.getString("mode","pen"),call.getBoolean("palmEnabled",true),call.getFloat("eraserSize",60f),call.getObject("appearance"));
                        call.resolve();
                    }catch(Exception error){call.reject(error.getMessage(),error);}
                };
                if (target == openingInk) {
                    work().execute(() -> configureOpeningView(target, configure));
                } else work().execute(configure);
                if (overlayPreview&&movedLayer) activity().removeInkSurface(owner,view);
            } catch (Exception error) { call.reject(error.getMessage(), error); }
        });
    }
    @PluginMethod public void ready(PluginCall call){
        getActivity().runOnUiThread(() -> {
            boolean nativeFrame = call.getBoolean("native", false);
            String owner = call.getString("owner", "");
            NativeInkView opening = openingInk;
            Runnable presented = () -> activity().boardReady(nativeFrame, call::resolve);
            if (opening == null) {
                presented.run();
            } else if (!nativeFrame) {
                inputRouter.remove(opening);
                inputBounds.remove(opening);
                detach(opening);
                work().execute(() -> {
                    opening.cancel();
                    publishOpeningContacts(owner, presented);
                });
            } else publishOpeningContacts(owner, presented);
        });
    }
    @PluginMethod public void updateStraightedges(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                if (straightedges == null && call.getData().getJSONArray("rulers").length() != 0) {
                    straightedges = new NativeStraightedges(activity(), getBridge().getWebView(),
                        new NativeStraightedges.Ink() {
                            @Override public boolean accepts(MotionEvent event, int pointer, float x, float y) {
                                NativeInkView target = surfaces.get(straightedges.owner());
                                RectF box = inputBounds.get(target);
                                return box != null && box.contains(x, y) &&
                                    target.acceptsStraightedge(event, pointer, x - box.left, y - box.top);
                            }
                            @Override public void sample(MotionEvent event, int pointer, int action, float x, float y, float cosine, float sine) {
                                NativeInkView target = surfaces.get(straightedges.owner());
                                RectF box = inputBounds.get(target);
                                if (box != null) target.submitStraightedge(event, pointer, action, x - box.left, y - box.top, cosine, sine);
                            }
                            @Override public void cancel(NativeInputStream contact) {
                                NativeInkView target = surfaces.get(straightedges.owner());
                                if (target != null) target.submitStraightedgeCancel(contact);
                            }
                        }, event -> notifyListeners("straightedge", event));
                    overlay().addView(straightedges, 0, new FrameLayout.LayoutParams(-1, -1));
                }
                if (straightedges != null) {
                    straightedges.replace(call.getData());
                    configureStraightedge();
                }
                call.resolve();
            } catch (Exception failure) {
                if (straightedges != null) { straightedges.cancel(); detach(straightedges); straightedges = null; }
                call.reject("Native straightedge configuration failed", failure);
            }
        });
    }
    private void configureStraightedge() {
        StraightedgeInput input = straightedgeInputs.get(straightedges.owner());
        if (input == null) straightedges.prepareInput(false, false, 36f, java.util.Collections.emptyList());
        else straightedges.prepareInput(input.enabled, input.palmEnabled, input.palm, input.blocked);
    }
    @PluginMethod public void settleStraightedge(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                if (straightedges != null && straightedges.owner().equals(call.getString("owner", ""))) {
                    straightedges.settle(call.getString("scope", ""), call.getString("id", ""),
                        call.getInt("request", 0), call.getObject("ruler"));
                }
                call.resolve();
            } catch (Exception failure) { call.reject("Unable to settle the native straightedge", failure); }
        });
    }

    private static List<RectF> readBounds(JSONArray boxes) throws org.json.JSONException {
        List<RectF> result = new ArrayList<>();
        if (boxes == null) return result;
        if (boxes.length() > 512) throw new IllegalArgumentException("Too many native input exclusions");
        for (int i = 0; i < boxes.length(); i++) {
            JSONArray box = boxes.getJSONArray(i);
            result.add(new RectF((float)box.getDouble(0), (float)box.getDouble(1), (float)box.getDouble(2), (float)box.getDouble(3)));
        }
        return result;
    }
    @PluginMethod public void checkpoint(PluginCall call){work().execute(()->publisher.execute(call::resolve));}
    @PluginMethod public void restore(PluginCall call){
        String owner=call.getString("owner",""),token=call.getString("token",""),png=call.getString("bitmap","");
        publisher.execute(()->{
            try{
                android.graphics.Bitmap bitmap=NativeScene.bitmap(png);
                getActivity().runOnUiThread(()->{
                    NativeInkView view=surfaces.get(owner);
                    if(view==null){call.reject("Split surface closed");return;}
                    work().execute(()->{
                        try{view.restorePersistent(bitmap,token);call.resolve();}
                        catch(Exception error){call.reject(error.getMessage(),error);}
                    });
                });
            }catch(Exception error){call.reject(error.getMessage(),error);}
        });
    }
    @PluginMethod public void acknowledge(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            NativeInkView view=surfaces.get(call.getString("owner",""));
            work().execute(()->{if(view!=null)view.acknowledge(call.getString("id",""),call.getString("elementId",""),call.getBoolean("complete",false));call.resolve();});
        });
    }
    @PluginMethod public void remove(PluginCall call) {
        getActivity().runOnUiThread(() -> { String owner = call.getString("owner", ""); straightedgeInputs.remove(owner); if(straightedges!=null&&straightedges.owner().equals(owner))configureStraightedge(); shortcutSurfaces.remove(owner); NativeInkView view = surfaces.remove(owner); if (view != null) { work().execute(view::cancel); activity().removeInkSurface(owner,view); inputRouter.remove(view); inputBounds.remove(view); detach(view); } refreshShortcuts(); call.resolve(); });
    }
    @Override protected void handleOnPause() { getActivity().runOnUiThread(() -> { if(straightedges!=null)straightedges.cancel(); if (openingInk != null && openingOwner == null) work().execute(openingInk::cancel); for (NativeInkView view : surfaces.values()) work().execute(view::cancel); inputRouter.clear(); interrupted.clear(); }); }
    private static void detach(android.view.View view) {
        if (view.getParent() instanceof ViewGroup) ((ViewGroup)view.getParent()).removeView(view);
    }
    @Override protected void handleOnDestroy() {
        getActivity().runOnUiThread(() -> {
            if (straightedges != null) { straightedges.cancel(); straightedges = null; }
            straightedgeInputs.clear();
            activity().boardInput().setInkListeners(null, null, null);
            activity().boardInput().setShortcuts(false);
            activity().setInkInput(null); if (openingInk != null && openingOwner == null) work().execute(openingInk::cancel); openingInk = null; for (NativeInkView view : surfaces.values()) work().execute(view::cancel); surfaces.clear(); inputBounds.clear(); inputRouter.clear(); work().execute(publisher::shutdown); if (layer != null) { detach(layer); layer = null; } if (overlay != null) { detach(overlay); overlay = null; } panelTouchLock = null; });
    }
}
