package com.fcjy.fcboard;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Picture;
import android.graphics.Color;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PathMeasure;
import android.graphics.RectF;
import android.graphics.LinearGradient;
import android.graphics.Shader;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executor;

/** Native Android contact state and retained coverage. No pen move enters
 * WebView. Completed paths are acknowledged after the normal scene paints. */
final class NativeInkView extends View {
    interface Events { void contact(JSObject event); }
    private final Events events;
    private final Executor publisher;
    private final java.util.concurrent.ScheduledExecutorService worker;
    private final NativeInkFrame.Producer overlayProducer;
    private volatile NativeInkFrame overlayFrame;
    private final Paint overlaySampling = new Paint(Paint.FILTER_BITMAP_FLAG);
    private Picture eraserPicture;
    private Bitmap eraserIcon;
    private boolean eraserArtFailed;
    // A producer can yield to new input between tiles. Keep the cursor in one
    // place for that whole frame, even if MOVE or UP arrives across a seam.
    static final class Cursors {
        private static final class Cursor {
            final RectF area = new RectF();
            Paint fallback;
        }
        private final List<Cursor> slots = new ArrayList<>();
        private int count;
        void clear() { count = 0; }
        void add(float x, float y, float halfWidth, float halfHeight, Paint fallback) {
            if (count == slots.size()) slots.add(new Cursor());
            Cursor cursor = slots.get(count++);
            cursor.area.set(x - halfWidth, y - halfHeight, x + halfWidth, y + halfHeight);
            cursor.fallback = fallback;
        }
        boolean intersects(int x, int y, int size) {
            for (int i = 0; i < count; i++) {
                if (slots.get(i).area.intersects(x, y, x + size, y + size)) return true;
            }
            return false;
        }
    }
    private final Cursors overlayCursors = new Cursors();
    private final Cursors directCursors = new Cursors();
    private final Map<NativeInputStream, Contact> active = new HashMap<>();
    private final Set<NativeInputStream> ownedDevices = new HashSet<>();
    private final Map<String, Contact> pending = new java.util.LinkedHashMap<>();
    // Keep the insertion order of lifted pens. Only a full canvas or a
    // pending non-pen overlay needs the complete ordered list.
    private final Map<Long, List<Contact>> liftedByCell = new HashMap<>();
    private final android.graphics.Rect previewClip = new android.graphics.Rect();
    private int pendingOverlays;

    private void indexLifted(Contact contact) {
        if (contact.finishedMasks == null) {
            pendingOverlays++;
            return;
        }
        for (Long key : contact.finishedMasks.keySet()) {
            liftedByCell.computeIfAbsent(key, ignored -> new ArrayList<>()).add(contact);
        }
    }

    private void unindexLifted(Contact contact) {
        if (contact.finishedMasks == null) {
            pendingOverlays--;
            return;
        }
        for (Long key : contact.finishedMasks.keySet()) {
            List<Contact> cell = liftedByCell.get(key);
            cell.remove(contact);
            if (cell.isEmpty()) liftedByCell.remove(key);
        }
    }

    private Iterable<Contact> visiblePending(Canvas canvas) {
        if (pending.isEmpty() || pendingOverlays != 0 || !canvas.getClipBounds(previewClip)) return pending.values();
        int size = NativeScene.SIZE;
        int x = Math.floorDiv(previewClip.left, size), y = Math.floorDiv(previewClip.top, size);
        if (previewClip.right > (x + 1) * size || previewClip.bottom > (y + 1) * size) return pending.values();
        return liftedByCell.getOrDefault(NativeScene.key(x, y), java.util.Collections.emptyList());
    }

    private static final class LiftedInkCut {
        final String gesture;
        final long liftedThrough;
        final Path path;
        final RectF bounds;
        LiftedInkCut(String gesture, long liftedThrough, Path path, RectF bounds) {
            this.gesture = gesture;
            this.liftedThrough = liftedThrough;
            this.path = path;
            this.bounds = bounds;
        }
    }
    private long liftedSequence, cutSequence;
    private final List<LiftedInkCut> liftedCuts = new ArrayList<>();
    private final List<RectF> blocked = new ArrayList<>();
    private final Paint regionFill = new Paint(Paint.ANTI_ALIAS_FLAG), selectionFill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private boolean enabled, palmEnabled = true, routedInput, multiStroke = true;
    private boolean inputReported;
    private final float touchSlop;
    private float eraserSize = 60;
    private String token = "", mode = "pen", inputSpace = "";
    synchronized void setInputSpace(String space) {
        if (!inputSpace.equals(space)) {
            if (!openingContacts()) cancel();
            inputSpace = space;
        }
    }
    private RectF selection;
    private String selectionKey="";
    private float selectionMinScale=.1f;
    private boolean selectionResize=true;
    synchronized void setSelection(org.json.JSONArray bounds,String key,float minimum,boolean resize){
        selectionKey=key;selectionMinScale=Math.max(.1f,Math.min(10,minimum));selectionResize=resize;
        selection=bounds==null?null:new RectF((float)bounds.optDouble(0),(float)bounds.optDouble(1),(float)bounds.optDouble(2),(float)bounds.optDouble(3));
        publishHit();
    }
    private float x, y, scale = 1, width = 4, unit = 1, opacity = 1, palm = 36;
    private int color = Color.BLACK;
    private boolean dashed, thickDashed;
    private float thickWidth, thickUnit, thickOpacity, thickThreshold;
    private int thickColor;
    private java.util.function.Supplier<NativeSceneView> retainedScene=()->null;
    private boolean strokeErase=true;
    private volatile boolean requirePresentedScene;
    private volatile NativeSceneView display;
    NativeSceneView displayScene(){return display;}
    void requirePresentedScene(boolean required) { requirePresentedScene = required; }
    private volatile boolean overlayPreview;
    synchronized void setDisplay(NativeSceneView view){display=view;}
    synchronized void setOverlayPreview(boolean enabled) {
        if (overlayPreview == enabled) return;
        cancel();
        overlayPreview = enabled;
        if(overlayProducer!=null){
            overlayFrame=null;
            if(enabled)resizeOverlay(getWidth(),getHeight());
            else overlayProducer.resize(0,0,0,0);
        }
        if (worker != null) post(() -> { setWillNotDraw(!overlayPreview); invalidate(); });
        else setWillNotDraw(!enabled);
        requestRender();
    }
    private void requestRender(){
        if (overlayPreview && overlayProducer != null) overlayProducer.invalidate(null);
        else if (overlayPreview) postInvalidateOnAnimation();
        else { NativeSceneView view=display;if(view!=null)view.requestRender(); }
    }
    private void requestRender(RectF bounds){
        if (overlayPreview && overlayProducer != null) overlayProducer.invalidate(bounds);
        else if (overlayPreview) postInvalidateOnAnimation();
        else { NativeSceneView view=display;if(view!=null)view.requestRender(bounds); }
    }
    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        NativeInkFrame frame = overlayFrame;
        if (overlayPreview && frame != null) {
            int save = canvas.save();
            canvas.scale((float)getWidth() / frame.width, (float)getHeight() / frame.height);
            frame.draw(canvas, new android.graphics.Rect(0, 0, frame.width, frame.height), overlaySampling);
            canvas.restoreToCount(save);
        }
    }
    @Override protected void onSizeChanged(int width,int height,int oldWidth,int oldHeight){
        super.onSizeChanged(width,height,oldWidth,oldHeight);
        if(overlayProducer!=null&&overlayPreview){
            overlayFrame=null;
            resizeOverlay(width,height);
        }
    }
    private void resizeOverlay(int width,int height){
        long pixelBudget = splitInk == null ? 1920L * 1080 : NativeInkFrame.SURFACE_PIXELS;
        overlayProducer.resize(width,height,
            NativeInkFrame.bufferWidth(width,height,pixelBudget),
            NativeInkFrame.bufferHeight(width,height,pixelBudget));
    }
    private NativeSplitInk splitInk;
    synchronized void setPersistent(boolean enabled){if(enabled&&splitInk==null)splitInk=new NativeSplitInk();else if(!enabled)splitInk=null;}
    synchronized void restorePersistent(android.graphics.Bitmap bitmap,String expected){
        if(splitInk==null||!token.equals(expected))throw new IllegalStateException("Split surface changed before restore");
        cancel();android.view.ViewGroup.LayoutParams size=getLayoutParams();
        splitInk.restore(bitmap,Math.max(1,size.width),Math.max(1,size.height));requestRender();
    }
    synchronized void setRetainedScene(java.util.function.Supplier<NativeSceneView> scene,boolean strokeErase){retainedScene=scene;this.strokeErase=strokeErase;}
    private org.json.JSONObject appearance, thickAppearance;
    private static final class InkCut {
        final String gesture;final int at;final float fromX,fromY,toX,toY,width,height;final Path path;
        InkCut(String gesture,int at,float fromX,float fromY,float toX,float toY,float width,float height,Path path){
            this.gesture=gesture;this.at=at;this.fromX=fromX;this.fromY=fromY;this.toX=toX;this.toY=toY;this.width=width;this.height=height;this.path=path;
        }
    }
    /** Append-only blocks let the publisher read a sealed range while input continues. */
    private static final class StrokePoints {
        static final int BLOCK = 64;
        float[][] blocks = new float[4][];
        private int count;
        int size() { return count; }
        void add(float x, float y, float pressure) {
            int block = count / BLOCK, offset = (count % BLOCK) * 3;
            if (block == blocks.length) blocks = java.util.Arrays.copyOf(blocks, blocks.length * 2);
            if (offset == 0) blocks[block] = new float[BLOCK * 3];
            float[] data = blocks[block];
            data[offset] = x;
            data[offset + 1] = y;
            data[offset + 2] = pressure;
            count++;
        }
        float get(int index, int component) {
            return blocks[index / BLOCK][(index % BLOCK) * 3 + component];
        }
    }
    static final class WritingFence {
        private final float cx, cy, halfWidth, halfHeight, cos, sin;

        WritingFence(org.json.JSONArray box) throws org.json.JSONException {
            cx = (float)box.getDouble(0); cy = (float)box.getDouble(1);
            halfWidth = (float)box.getDouble(2); halfHeight = (float)box.getDouble(3);
            cos = (float)box.getDouble(4); sin = (float)box.getDouble(5);
        }

        boolean contains(float x, float y) {
            float dx = x - cx, dy = y - cy;
            return Math.abs(dx * cos + dy * sin) <= halfWidth + .0001f &&
                Math.abs(dy * cos - dx * sin) <= halfHeight + .0001f;
        }
    }
    private List<WritingFence> writingFences = java.util.Collections.emptyList();
    synchronized void setWritingFences(List<WritingFence> fences) { writingFences = fences; }

    private static final class Contact {
        String id = UUID.randomUUID().toString(), token, pointerType, mode, elementId;
        long nativeSequence, sentSequence, liftedAt, lastCut;
        final StrokePoints points = new StrokePoints();
        NativeInkRaster coverage() { return brush == null ? raster : brush.coverage(); }
        final RectF bounds=new RectF(), tipDamage=new RectF(), batchDamage=new RectF();
        final Path path = new Path();
        final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        float major, minor, lastX, lastY, rasterX, rasterY, inkUnit;
        boolean palm, awaitingFrame, strokeErase, pressureSamples;
        float sizeReference, lastForce = .5f;
        NativeInputStream stream;
        WritingFence fence;
        NativeBrush brush;
        java.util.function.Supplier<NativeBrush> brushFactory;
        final List<InkCut> cuts=new ArrayList<>();
        NativeInkRaster raster;
        Map<Long,android.graphics.Bitmap> finishedMasks;
        final Path delta = new Path(), tip = new Path();
        long revision;
        float dashOn, dashOff, dashDistance;
        final PathMeasure measure = new PathMeasure();
        int sent, broadSamples;
        boolean establishedPen;
        int pendingSegments, pendingSource;
        float pendingTravel;
        final RectF writingBounds = new RectF();
        RectF sentWritingBounds;
        boolean waitingForWritingBounds;
        long writingBoundsSentAt;
        RectF selection;
        float anchorX,anchorY,transformScale=1,dx,dy,startX,startY;
        boolean resize;
        float minimumScale;
    }
    NativeInkView(Context context, Events events) { this(context, events, Runnable::run); }
    NativeInkView(Context context, Events events, Executor publisher) {
        this(context,events,publisher,null);
    }
    NativeInkView(Context context, Events events, Executor publisher, java.util.concurrent.ScheduledExecutorService worker) {
        super(context); setWillNotDraw(true); this.events = events; this.publisher = publisher; this.worker=worker;
        overlayProducer=worker==null?null:new NativeInkFrame.Producer(worker,canvas -> paintCanvas(canvas, overlayCursors),()->true,this::beginOverlayFrame,frame->{
            if(overlayPreview){overlayFrame=frame;postInvalidateOnAnimation();}
        });
        if (overlayProducer != null) overlayProducer.followDisplay(this);
        touchSlop = ViewConfiguration.get(context).getScaledTouchSlop();
        selectionFill.setColor(Color.argb(128,3,136,236)); regionFill.setColor(Color.argb(48, 255, 0, 0)); setFocusable(false);
    }
    private boolean openingContacts() { return NativeBoardStartup.CONTACT_TOKEN.equals(token); }
    synchronized boolean hasOpenOpeningContact() {
        return active.values().stream().anyMatch(contact -> NativeBoardStartup.CONTACT_TOKEN.equals(contact.token));
    }
    synchronized boolean keepsOpeningCoordinates(float x, float y, float scale) {
        return this.x == x && this.y == y && this.scale == scale;
    }

    synchronized void configure(String token, boolean enabled, float x, float y, float scale, float width, float unit, float opacity, String color, boolean dashed, float palm, List<RectF> blocked, org.json.JSONObject thick, float threshold, String mode, boolean palmEnabled, float eraserSize, org.json.JSONObject appearance) {
        // A toolbar update configures the next contact. The input router
        // already owns existing pointers until UP/CANCEL.
        if ((scale != this.scale || x != this.x || y != this.y)
                && !openingContacts()) cancel();
        if (!mode.equals("pen") && !mode.equals("select") && !mode.equals("regionErase") && !mode.equals("erase")) throw new IllegalArgumentException("Invalid native gesture mode");
        this.palmEnabled = palmEnabled; this.eraserSize = eraserSize;
        this.appearance = appearance;
        this.thickAppearance = thick == null ? null : thick.optJSONObject("appearance");
        this.token = token; this.mode = mode; this.enabled = enabled; this.x = x; this.y = y; this.scale = scale; this.width = width; this.unit = unit; this.opacity = opacity;
        final int visibility=overlayPreview&&splitInk!=null&&!enabled?INVISIBLE:VISIBLE;
        if(worker==null)setVisibility(visibility);
        else post(() -> setVisibility(visibility));
        if(enabled&&!inputReported){inputReported=true;MainActivity.startup("input.enabled");}
        this.color = Color.parseColor(color); this.dashed = dashed; this.palm = palm; this.blocked.clear(); this.blocked.addAll(blocked);
        thickThreshold = thick == null ? 0 : threshold;
        if (thick != null) {
            thickColor = Color.parseColor(thick.optString("color", color));
            thickWidth = (float)thick.optDouble("penWidth", width); thickUnit = (float)thick.optDouble("unit", unit);
            thickOpacity = (float)thick.optDouble("opacity", opacity); thickDashed = thick.optBoolean("dashed", dashed);
            if (!Float.isFinite(thickWidth + thickUnit + thickOpacity + thickThreshold) || thickWidth <= 0 || thickUnit <= 0 || thickOpacity < 0 || thickOpacity > 1) throw new IllegalArgumentException("Invalid native thick pen profile");
        }
        publishHit();
    }
    synchronized void setMultiStroke(boolean value) { multiStroke = value; publishHit(); }
    private boolean blocked(float cssX, float cssY) { for (RectF rect : blocked) if (rect.contains(cssX, cssY)) return true; return false; }
    private static final class Hit {
        final boolean enabled, selectionResize, multiStroke, palmEnabled;
        final float x,y,scale,palm;
        final String mode,selectionKey;
        final List<RectF> blocked;
        final RectF selection;
        Hit(boolean enabled,float x,float y,float scale,String mode,List<RectF> blocked,RectF selection,
            String selectionKey,boolean selectionResize,boolean multiStroke,boolean palmEnabled,float palm){
            this.enabled=enabled;this.x=x;this.y=y;this.scale=scale;this.mode=mode;this.blocked=blocked;
            this.selection=selection;this.selectionKey=selectionKey;this.selectionResize=selectionResize;
            this.multiStroke=multiStroke;this.palmEnabled=palmEnabled;this.palm=palm;
        }
    }
    private volatile Hit hit;
    private void publishHit(){
        hit=new Hit(enabled,x,y,scale,mode,
            java.util.Collections.unmodifiableList(new ArrayList<>(blocked)),selection,selectionKey,
            selectionResize,multiStroke,palmEnabled,palm);
    }
    boolean accepts(MotionEvent event,int index,float offsetX,float offsetY){
        Hit state=hit;
        if(state==null||!state.enabled||(event.getButtonState()&(MotionEvent.BUTTON_SECONDARY|MotionEvent.BUTTON_TERTIARY))!=0)return false;
        NativeSceneView committed = display;
        if (requirePresentedScene && (committed == null || !committed.hasPresentedFrame())) return false;
        float cssX=state.x+(event.getX(index)-offsetX)/state.scale,cssY=state.y+(event.getY(index)-offsetY)/state.scale;
        RectF selection=state.selection;
        if(state.mode.equals("select")&&selection!=null&&cssX>=selection.left-20&&cssX<selection.right+20&&cssY>=selection.top-20&&cssY<selection.bottom+20){
            NativeSceneView scene=display;
            if(scene==null&&worker==null)scene=retainedScene.get();
            if(scene==null||!scene.canTransform(state.selectionKey))return false;
            boolean corner=(Math.abs(cssX-selection.left)<20||Math.abs(cssX-selection.right)<20)&&(Math.abs(cssY-selection.top)<20||Math.abs(cssY-selection.bottom)<20);
            if(corner&&!state.selectionResize)return false;
        }
        for(RectF box:state.blocked)if(box.contains(cssX,cssY))return false;
        return true;
    }
    private boolean palm(MotionEvent event, int index) {
        int tool = event.getToolType(index);
        return tool != MotionEvent.TOOL_TYPE_STYLUS && tool != MotionEvent.TOOL_TYPE_MOUSE && tool != MotionEvent.TOOL_TYPE_ERASER
            && Math.min(event.getTouchMajor(index), event.getTouchMinor(index)) / scale >= palm;
    }
    private static NativeInputStream key(MotionEvent event, int index) { return new NativeInputStream(event, index); }
    boolean provisionalFinger(MotionEvent event,int index,float travel){
        Hit state=hit;
        return state!=null&&!state.multiStroke&&state.mode.equals("pen")&&travel<40*state.scale
            && event.getToolType(index)==MotionEvent.TOOL_TYPE_FINGER
            && !(state.palmEnabled&&Math.min(event.getTouchMajor(index),event.getTouchMinor(index))/state.scale>=state.palm);
    }
    private boolean writing() { for (Contact contact : active.values()) if (contact.mode.equals("pen")) return true; return false; }
    private boolean erasing() { for (Contact contact : active.values()) if (contact.mode.equals("erase")) return true; return false; }
    private Contact start(MotionEvent event, int index, boolean erase, boolean temporary, boolean candidate, float offsetX, float offsetY) {
        return start(event,index,erase,temporary,candidate,offsetX,offsetY,null);
    }
    private boolean reportedOpeningContact;
    private Contact start(MotionEvent event, int index, boolean erase, boolean temporary, boolean candidate, float offsetX, float offsetY, Contact deferred) {
        if (!reportedOpeningContact && !erase && !candidate && NativeBoardStartup.CONTACT_TOKEN.equals(token)) {
            reportedOpeningContact = true;
            MainActivity.startup("native.first-contact");
        }
        Contact contact = new Contact(); contact.token = token; contact.mode = candidate ? "palm" : erase ? "erase" : mode; contact.palm = temporary;
        contact.stream = new NativeInputStream(event);
        contact.strokeErase = strokeErase;
        if (contact.mode.equals("pen")) {
            float cssX = x + (event.getX(index) - offsetX) / scale;
            float cssY = y + (event.getY(index) - offsetY) / scale;
            for (int i = writingFences.size() - 1; i >= 0; i--) {
                WritingFence limit = writingFences.get(i);
                if (limit.contains(cssX, cssY)) { contact.fence = limit; break; }
            }
            contact.elementId = contact.id;
            NativeSceneView scene = retainedScene.get();
            if (scene != null) contact.nativeSequence = scene.sequence();
        }
        int tool = event.getToolType(index);
        contact.pointerType = tool == MotionEvent.TOOL_TYPE_STYLUS || tool == MotionEvent.TOOL_TYPE_ERASER ? "pen" : tool == MotionEvent.TOOL_TYPE_MOUSE ? "mouse" : "touch";
        float major = event.getTouchMajor(index), minor = event.getTouchMinor(index);
        if (major <= 0 && minor <= 0) {
            major = event.getToolMajor(index);
            minor = event.getToolMinor(index);
        }
        contact.major = erase ? eraserSize : Math.max(0, major) / scale;
        contact.minor = erase ? eraserSize * 1.2f : Math.max(0, minor) / scale;
        float contactSize = Math.min(contact.major, contact.minor);
        boolean useThick = !erase && thickThreshold > 0 && contactSize >= thickThreshold;
        float penWidth = useThick ? thickWidth : width, penUnit = useThick ? thickUnit : unit;
        contact.inkUnit = penUnit * scale;
        contact.paint.setColor(useThick ? thickColor : color);
        contact.paint.setAlpha(Math.round((useThick ? thickOpacity : opacity) * Color.alpha(useThick ? thickColor : color)));
        contact.paint.setStrokeWidth(penWidth * scale); contact.paint.setStyle(Paint.Style.STROKE);
        contact.paint.setStrokeCap(Paint.Cap.ROUND); contact.paint.setStrokeJoin(Paint.Join.ROUND);
        if (useThick ? thickDashed : dashed) {
            contact.dashOn = Math.max(penWidth * 1.6f, 8 * penUnit) * scale;
            contact.dashOff = Math.max(penWidth * 1.8f, 10 * penUnit) * scale;
            contact.paint.setPathEffect(new DashPathEffect(new float[]{contact.dashOn, contact.dashOff}, 0));
        }
        if(contact.mode.equals("select")&&selection!=null){
            float cssX=x+(event.getX(index)-offsetX)/scale,cssY=y+(event.getY(index)-offsetY)/scale;
            RectF hit=new RectF(selection);hit.inset(-20,-20);NativeSceneView scene=retainedScene.get();
            if(hit.contains(cssX,cssY)&&scene!=null&&scene.canTransform(selectionKey)){
                contact.mode="transform";contact.selection=new RectF(selection);
                contact.startX=cssX;contact.startY=cssY;
                boolean west=Math.abs(cssX-selection.left)<20,east=Math.abs(cssX-selection.right)<20;
                boolean north=Math.abs(cssY-selection.top)<20,south=Math.abs(cssY-selection.bottom)<20;
                contact.resize=selectionResize&&(west||east)&&(north||south);
                contact.minimumScale=selectionMinScale;
                contact.anchorX=west?selection.right:selection.left;contact.anchorY=north?selection.bottom:selection.top;
            }
        }
        if (contact.mode.equals("select") || contact.mode.equals("regionErase")) {
            contact.paint.setColor(contact.mode.equals("select") ? Color.rgb(22, 182, 241) : Color.RED);
            contact.paint.setAlpha(255); contact.paint.setStrokeWidth((contact.mode.equals("select") ? 1.5f : 2f) * scale);
            contact.paint.setPathEffect(new DashPathEffect(contact.mode.equals("select") ? new float[]{7 * scale, 7 * scale} : new float[]{8 * scale, 16 * scale}, 0));
        }
        if (contact.mode.equals("pen")) {
            org.json.JSONObject profile = useThick && thickAppearance != null ? thickAppearance : appearance;
            if (profile != null) {
                float force = event.getPressure(index);
                boolean enabled = splitInk == null && profile.optBoolean("pressureEnabled", false);
                // Infrared panels can report a constant 1 and a changing contact
                // diameter. Keep the estimate local to this pointer and stroke.
                if (enabled && tool == MotionEvent.TOOL_TYPE_FINGER && (force == 1 || force == 0)
                        && Math.min(event.getTouchMajor(index), event.getTouchMinor(index)) > 0) {
                    contact.sizeReference = Math.max(1, (thickThreshold > 0 ? thickThreshold : palm / 3) * scale);
                }
                boolean pressure = enabled && (contact.sizeReference > 0 ||
                    (force > 0 && force < 1 && (tool == MotionEvent.TOOL_TYPE_STYLUS || contact.pointerType.equals("touch"))));
                contact.pressureSamples = pressure;
                boolean hard = "hard".equals(profile.optString("pen"));
                boolean nib = hard && profile.optBoolean("nib", false);
                if ("brush".equals(profile.optString("pen")) || (hard && (nib || pressure))) {
                    float variation=(float)profile.optDouble("variation",45),physicalWidth=penWidth*scale,physicalUnit=penUnit*scale;
                    boolean simulate = !pressure;
                    int viewportWidth=getWidth(),viewportHeight=getHeight();
                    contact.brushFactory=()->new NativeBrush(physicalWidth,physicalUnit,variation,simulate,viewportWidth,viewportHeight,hard,nib);
                    contact.brush=contact.brushFactory.get();
                    contact.paint.setStyle(Paint.Style.FILL); contact.paint.setPathEffect(null);
                }
                org.json.JSONObject rainbow = profile.optJSONObject("rainbow");
                if (rainbow != null) {
                    org.json.JSONArray colors = rainbow.optJSONArray("colors"), positions = rainbow.optJSONArray("positions");
                    if (colors != null && positions != null && colors.length() >= 2 && colors.length() <= 16 && positions.length() == colors.length()) {
                        int[] stops = new int[colors.length()]; float[] offsets = new float[stops.length];
                        for (int i = 0; i < stops.length; i++) { stops[i] = Color.parseColor(colors.optString(i)); offsets[i] = (float)positions.optDouble(i); }
                        contact.paint.setShader(new LinearGradient(0, 0, getWidth(), 0, stops, offsets, Shader.TileMode.CLAMP));
                    }
                }
                org.json.JSONObject gradient = profile.optJSONObject("gradient");
                if (gradient != null) {
                    org.json.JSONArray colors = gradient.optJSONArray("colors");
                    if (colors != null && colors.length() >= 2 && colors.length() <= 16) {
                        int[] stops = new int[colors.length()];
                        for (int i = 0; i < stops.length; i++) stops[i] = Color.parseColor(colors.optString(i));
                        float startX = (float)gradient.optDouble("x", 0) * scale, startY = (float)gradient.optDouble("y", 0) * scale;
                        float size = (float)gradient.optDouble("size", 320) * scale;
                        if (Float.isFinite(startX + startY + size) && size > 0) contact.paint.setShader(new LinearGradient(startX, startY, startX + size, startY + size, stops, null, Shader.TileMode.MIRROR));
                    }
                }
            }
        }
        if (contact.mode.equals("pen") && contact.brush == null) contact.raster = new NativeInkRaster(getWidth(), getHeight());
        active.put(key(event, index), contact);
        float startX=event.getX(index)-offsetX,startY=event.getY(index)-offsetY;
        if(candidate || contact.mode.equals("pen")){contact.startX=startX;contact.startY=startY;}
        if(deferred==null)sample(contact,startX,startY,forceAt(contact,event,index,-1),true);
        else for(int i=0;i<deferred.points.size();i++){
            sample(contact,(deferred.points.get(i,0)-x)*scale,(deferred.points.get(i,1)-y)*scale,deferred.points.get(i,2),i==0);
        }
        renderSamples(contact, event.getEventTime());
        if (!candidate) { emit(contact, "start", false); contact.sent = 1; }
        contact.awaitingFrame = erase && !candidate;
        return contact;
    }
    private void finish(Contact contact) {
        flushStroke(contact);
        if (contact.brush != null) contact.finishedMasks = contact.brush.finish();
        else if (contact.raster != null) contact.finishedMasks = contact.raster.finish(contact.tip, contact.paint, contact.points.size()-1);
        if (contact.mode.equals("pen")) {
            for (Contact eraser : active.values()) {
                if (eraser.mode.equals("erase") && (eraser.nativeSequence > eraser.sentSequence ||
                    (splitInk != null && eraser.points.size() > eraser.sent))) emit(eraser, "move", false);
            }
        }
        NativeSceneView scene = retainedScene.get();
        if (contact.mode.equals("pen") && scene != null) contact.nativeSequence = scene.sequence();
        if(splitInk!=null){
            splitInk.size(getWidth(),getHeight());
            if(contact.mode.equals("pen")){
                // Preserve raster operation order for export/undo when a writer
                // finishes during another contact's ongoing eraser gesture.
                splitInk.commit(contact.finishedMasks.keySet(), target -> draw(target, contact));
            }
            else if(contact.mode.equals("erase"))splitInk.finish(contact.id);
        } else if (!contact.mode.equals("erase")) {
            if (contact.mode.equals("pen")) contact.liftedAt = ++liftedSequence;
            pending.put(contact.id, contact);
            indexLifted(contact);
        }
        // UP may repeat the last sample, so sample() need not invalidate. The
        // cursor is transient input, never wait for asynchronous vector/JS ack.
        if (contact.mode.equals("erase")) {
            invalidateEraserCursor(contact);
        } else if (contact.mode.equals("pen")) {
            requestRender(contact.tipDamage);
        } else requestRender(contact.bounds);
        emit(contact, "end", true);
    }
    synchronized void setRoutedInput() { routedInput = true; }
    private final java.util.concurrent.atomic.AtomicInteger queuedInput = new java.util.concurrent.atomic.AtomicInteger();
    boolean inputWaiting() { return queuedInput.get() != 0; }
    void submitTouch(MotionEvent event,float x,float y) {
        if(worker==null){handleTouchEvent(event,x,y);return;}
        if(worker.isShutdown())return;
        MotionEvent retained=MotionEvent.obtain(event);
        queuedInput.incrementAndGet();
        try{worker.execute(()->{
            queuedInput.decrementAndGet();
            android.os.Trace.beginSection("NativeInk.input");
            try{
                long now=android.os.SystemClock.uptimeMillis(), delay=now-retained.getEventTime();
                if (android.os.Build.VERSION.SDK_INT >= 29 && android.os.Trace.isEnabled()) {
                    android.os.Trace.setCounter("Fcboard ink input age ms", delay);
                }
                BoardPerformance.reportInputDelay(delay);
                if(delay>=50&&now-lastInputReport>=1000){
                    lastInputReport=now;
                    android.util.Log.w("NativeInk", "Input age "+delay+" ms; pointers="+retained.getPointerCount());
                }
                handleTouchEvent(retained,x,y);
            }finally{android.os.Trace.endSection();retained.recycle();}
        });}catch(java.util.concurrent.RejectedExecutionException closing){
            queuedInput.decrementAndGet();
            retained.recycle();
        }
    }
    private long lastInputReport;
    void submitCancel(NativeInputStream stream) {
        if(worker==null)cancelStream(stream);
        else if(!worker.isShutdown())worker.execute(()->cancelStream(stream));
    }
    @Override public boolean onTouchEvent(MotionEvent event) { return !routedInput && handleTouchEvent(event, 0, 0); }
    synchronized boolean handleTouchEvent(MotionEvent event, float offsetX, float offsetY) {
        return routeTouchEvent(event, offsetX, offsetY);
    }
    private boolean routeTouchEvent(MotionEvent event, float offsetX, float offsetY) {
        int action = event.getActionMasked(), index = event.getActionIndex();
        NativeInputStream device = new NativeInputStream(event);
        // Android includes the newest coordinates of every finger even when
        // the action concerns a different one. Preserve these corners/tips.
        if (action == MotionEvent.ACTION_POINTER_DOWN || action == MotionEvent.ACTION_POINTER_UP) {
            for (int i = 0; i < event.getPointerCount(); i++) {
                if (i == index) continue;
                Contact writer = active.get(key(event, i));
                if (writer != null && writer.mode.equals("pen") && samplePointer(writer, event, i, offsetX, offsetY)) {
                    active.remove(key(event, i));
                    finish(writer);
                }
            }
        }
        if (action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_POINTER_DOWN) {
            if (action == MotionEvent.ACTION_DOWN) cancelStream(device);
            float cssX = x + (event.getX(index)-offsetX) / scale, cssY = y + (event.getY(index)-offsetY) / scale;
            if (!enabled || (event.getButtonState() & (MotionEvent.BUTTON_SECONDARY | MotionEvent.BUTTON_TERTIARY)) != 0 || blocked(cssX, cssY)) return ownedDevices.contains(device);
            boolean broad = palmEnabled && palm(event, index);
            boolean candidate = mode.equals("pen") && broad;
            boolean temporary = candidate || (broad && (mode.equals("erase") || mode.equals("regionErase"))) || event.getToolType(index) == MotionEvent.TOOL_TYPE_ERASER;
            boolean erase = temporary || mode.equals("erase");
            if (!erase && !mode.equals("pen") && !active.isEmpty()) return true;
            if (erase && !candidate && erasing()) return ownedDevices.contains(device);
            if (!erase && mode.equals("pen") && !multiStroke && writing()) { ownedDevices.add(device); return true; }
            ownedDevices.add(device);
            start(event, index, erase, temporary, candidate, offsetX, offsetY);
            return true;
        }
        if (action == MotionEvent.ACTION_MOVE) {
            for (int i = 0; i < event.getPointerCount(); i++) {
                Contact contact = active.get(key(event, i)); if (contact == null) continue;
                if (contact.mode.equals("pen") && palmEnabled && !contact.establishedPen) {
                    boolean broad = palm(event,i);
                    if (!broad && Math.hypot(event.getX(i)-offsetX-contact.startX,
                            event.getY(i)-offsetY-contact.startY) >= touchSlop) contact.establishedPen = true;
                    contact.broadSamples=broad?contact.broadSamples+1:0;
                    // A single distorted infrared report must not cancel a finger.
                    if(contact.broadSamples>=2){
                        active.remove(key(event,i));
                        cancelContact(contact);
                        start(event,i,true,true,true,offsetX,offsetY);continue;
                    }
                }
                if (contact.mode.equals("palm")) {
                    if(!palm(event,i))contact=start(event,i,false,false,false,offsetX,offsetY,contact);
                    else {
                        if (erasing()) continue;
                        if (Math.hypot(event.getX(i)-offsetX-contact.startX, event.getY(i)-offsetY-contact.startY) < touchSlop) {
                            for(int h=0;h<event.getHistorySize();h++)sample(contact,event.getHistoricalX(i,h)-offsetX,event.getHistoricalY(i,h)-offsetY,event.getHistoricalPressure(i,h),false);
                            sample(contact,event.getX(i)-offsetX,event.getY(i)-offsetY,event.getPressure(i),false);continue;
                        }
                        contact.mode = "erase";
                        if (strokeErase) {
                            NativeSceneView scene = retainedScene.get();
                            float fromX=contact.startX, fromY=contact.startY;
                            for (int j=0;j<contact.points.size();j++) {
                                float nextX=(contact.points.get(j,0)-x)*scale, nextY=(contact.points.get(j,1)-y)*scale;
                                eraseSample(contact,scene,fromX,fromY,nextX,nextY);
                                fromX=nextX; fromY=nextY;
                            }
                        }
                        emit(contact, "start", false); contact.sent = 1; contact.awaitingFrame = true;
                    }
                }
                if (samplePointer(contact, event, i, offsetX, offsetY)) {
                    active.remove(key(event, i));
                    finish(contact);
                }
            }
            return ownedDevices.contains(device);
        }
        if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_POINTER_UP) {
            Contact contact = active.remove(key(event, index));
            if(contact!=null&&contact.mode.equals("palm")&&!palm(event,index)){
                contact=start(event,index,false,false,false,offsetX,offsetY,contact);active.remove(key(event,index));
            }
            if (contact != null && !contact.mode.equals("palm")) {
                samplePointer(contact, event, index, offsetX, offsetY);
                finish(contact);
            }
            boolean handled = ownedDevices.contains(device);
            if (action == MotionEvent.ACTION_UP) ownedDevices.remove(device);
            return handled;
        }
        if (action == MotionEvent.ACTION_CANCEL) { boolean handled = ownedDevices.contains(device); cancelStream(device); return handled; }
        return ownedDevices.contains(device);
    }
    private static float forceAt(Contact contact, MotionEvent event, int i, int history) {
        float force = history < 0 ? event.getPressure(i) : event.getHistoricalPressure(i, history);
        if (contact.sizeReference == 0) return force;
        if (force > 0 && force < 1) {
            contact.sizeReference = 0;
            return force;
        }
        float diameter = history < 0 ? Math.min(event.getTouchMajor(i), event.getTouchMinor(i))
            : Math.min(event.getHistoricalTouchMajor(i, history), event.getHistoricalTouchMinor(i, history));
        if (diameter > 0) contact.lastForce = diameter / (diameter + contact.sizeReference);
        return contact.lastForce;
    }
    private boolean samplePointer(Contact contact, MotionEvent event, int i, float offsetX, float offsetY) {
        boolean crossed = false;
        int history = event.getHistorySize();
        int start = contact.mode.equals("transform") ? history : 0;
        for (int h = start; h <= history; h++) {
            boolean current = h == history;
            float px = (current ? event.getX(i) : event.getHistoricalX(i, h)) - offsetX;
            float py = (current ? event.getY(i) : event.getHistoricalY(i, h)) - offsetY;
            if (contact.fence != null && !contact.fence.contains(x + px / scale, y + py / scale)) {
                crossed = true;
                break;
            }
            sample(contact, px, py, forceAt(contact, event, i, current ? -1 : h), false);
        }
        renderSamples(contact, event.getEventTime());
        if (!crossed) publishWritingBounds(contact);
        return crossed;
    }
    // Unbuffered panels usually deliver one point per MOVE. Join the stable
    // curves across events up to the next actual draw, lift, or eraser barrier.
    // Bound work and the raster footprint even if presentation is stalled.
    private void flushStroke(Contact contact) {
        if (contact.pendingSegments == 0) return;
        contact.raster.commit(contact.delta, contact.paint, contact.pendingSource);
        contact.pendingSegments = 0;
        contact.pendingTravel = 0;
        contact.delta.rewind();
        updateTip(contact);
    }
    private void updateTip(Contact contact) {
        contact.tip.rewind();
        contact.tip.moveTo(contact.rasterX, contact.rasterY);
        contact.tip.lineTo(contact.lastX, contact.lastY);
        contact.revision++;
    }
    private void renderSamples(Contact contact, long sampleTime) {
        NativeSceneView surface = display;
        if (surface != null && !contact.batchDamage.isEmpty()) {
            // Preserve each historical point, then send a single local update
            // for this contact after its newest position has been drawn.
            surface.requestInkRender(contact.batchDamage, sampleTime);
            contact.batchDamage.setEmpty();
        }
    }
    private void sample(Contact contact, float px, float py, float pressure, boolean first) {
        if(contact.mode.equals("transform")){
            float cssX=x+px/scale,cssY=y+py/scale;
            if(contact.resize){
                float width=contact.selection.width(),height=contact.selection.height();
                float changeX=(contact.anchorX==contact.selection.right?-1:1)*(cssX-contact.startX);
                float changeY=(contact.anchorY==contact.selection.bottom?-1:1)*(cssY-contact.startY);
                contact.transformScale=Math.max(contact.minimumScale,Math.min(10f,((width+changeX)/Math.max(1,width)+(height+changeY)/Math.max(1,height))/2));
            }else{contact.dx=cssX-contact.startX;contact.dy=cssY-contact.startY;}
            NativeSceneView scene=retainedScene.get();
            if(scene!=null)scene.transformSelection(contact.id,contact.transformScale,contact.dx*scale,contact.dy*scale,(contact.anchorX-x)*scale,(contact.anchorY-y)*scale);
            contact.lastX=px;contact.lastY=py;
            if(first)contact.points.add(cssX,cssY,pressure);
            return;
        }
        if (contact.points.size() >= 120000) return;
        if (!first) {
            float dx = px - contact.lastX, dy = py - contact.lastY;
            float minimum = .15f * scale;
            if (dx * dx + dy * dy < minimum * minimum) return;
        }
        if (contact.mode.equals("erase") && contact.strokeErase)
            eraseSample(contact,retainedScene.get(),first?px:contact.lastX,first?py:contact.lastY,px,py);
        // Quadratic centerlines stay inside their control points. Expand their
        // damage by the actual maximum nib radius and the antialias fringe.
        float pad = 2 + (contact.brush != null ? contact.brush.maximumRadius() : contact.paint.getStrokeWidth() / 2);
        float padX=contact.mode.equals("erase")?Math.max(pad,contact.major*scale/2+2):pad;
        float padY=contact.mode.equals("erase")?Math.max(pad,contact.minor*scale/2+2):pad;
        RectF damage=contact.tipDamage;
        damage.set(px-padX,py-padY,px+padX,py+padY);
        if (!first) {
            damage.union(contact.lastX-padX, contact.lastY-padY, contact.lastX+padX, contact.lastY+padY);
            if (contact.raster != null) {
                // The previous midpoint starts both the provisional tip being
                // replaced and the permanent segment. Earlier ink is unchanged.
                damage.union(contact.rasterX-padX, contact.rasterY-padY,
                    contact.rasterX+padX, contact.rasterY+padY);
            } else if (contact.brush != null) {
                // The variable-width tail can still taper across two intervals.
                for(int i=Math.max(0,contact.points.size()-3);i<contact.points.size()-1;i++){
                    float atX=(contact.points.get(i,0)-x)*scale,atY=(contact.points.get(i,1)-y)*scale;
                    damage.union(atX-padX,atY-padY,atX+padX,atY+padY);
                }
            }
        }
        NativeSceneView surface = display;
        if ((contact.mode.equals("select") || contact.mode.equals("regionErase")) && contact.points.size() >= 2) {
            float ox = (contact.points.get(0,0) - x) * scale, oy = (contact.points.get(0,1) - y) * scale;
            invalidateLasso(ox, oy, contact.lastX, contact.lastY, px, py, pad, lassoBand, this::requestRender);
        } else if (!overlayPreview && surface != null && (contact.mode.equals("pen") || contact.mode.equals("erase"))) {
            contact.batchDamage.union(damage);
        } else requestRender(damage);
        if(first)contact.bounds.set(damage);else contact.bounds.union(damage);
        float cssX = x + px / scale, cssY = y + py / scale;
        contact.points.add(cssX, cssY, pressure);
        if (contact.mode.equals("pen")) {
            RectF extent = contact.writingBounds;
            if (first) extent.set(cssX, cssY, cssX, cssY);
            else extent.set(Math.min(extent.left, cssX), Math.min(extent.top, cssY),
                Math.max(extent.right, cssX), Math.max(extent.bottom, cssY));
        }
        geometry(contact,px,py,pressure,first,contact.points.size()-1);
    }
    private final RectF lassoBand = new RectF();

    // Appending a point changes only the triangle swept by the closing edge
    // and the new outline. Bound strips along that edge so a diagonal lasso
    // does not repaint the entire rectangle between the finger and its start.
    static void invalidateLasso(float ox, float oy, float ax, float ay, float bx, float by,
            float pad, RectF band, java.util.function.Consumer<RectF> invalidate) {
        float span = Math.max(Math.max(Math.abs(ax - ox), Math.abs(ay - oy)),
            Math.max(Math.abs(bx - ox), Math.abs(by - oy)));
        int count = Math.max(1, Math.min(32, (int)Math.ceil(span / NativeInkFrame.TILE)));
        float left = ox, right = ox, top = oy, bottom = oy;
        for (int i = 1; i <= count; i++) {
            float t = (float)i / count;
            float nextLeft = ox + (Math.min(ax, bx) - ox) * t;
            float nextRight = ox + (Math.max(ax, bx) - ox) * t;
            float nextTop = oy + (Math.min(ay, by) - oy) * t;
            float nextBottom = oy + (Math.max(ay, by) - oy) * t;
            band.set(Math.min(left, nextLeft) - pad, Math.min(top, nextTop) - pad,
                Math.max(right, nextRight) + pad, Math.max(bottom, nextBottom) + pad);
            invalidate.accept(band);
            left = nextLeft; right = nextRight; top = nextTop; bottom = nextBottom;
        }
    }
    private void eraseSample(Contact contact, NativeSceneView scene, float fromX, float fromY, float px, float py) {
        Path cut=NativeSceneView.sweep(fromX,fromY,px,py,contact.major*scale,contact.minor*scale);
        RectF area=new RectF();cut.computeBounds(area,true);
        if(scene!=null)contact.nativeSequence=scene.enqueueErase(contact.id,cut,area);
        // All the sweep segments in one MotionEvent share one presentation.
        if (!overlayPreview && display != null) contact.batchDamage.union(area);
        else requestRender(area);
        if(splitInk!=null){splitInk.size(getWidth(),getHeight());splitInk.erase(contact.id,cut,area);}
        // A pen lifted before this sample may still be awaiting its scene frame.
        // Defer its mask work until presentation. If the scene installs it first,
        // the retained scene already has this sweep and no preview copy is needed.
        if (!liftedByCell.isEmpty()) liftedCuts.add(new LiftedInkCut(contact.id,liftedSequence,cut,area));
        for(Contact writer:active.values())if(writer.mode.equals("pen")&&RectF.intersects(writer.bounds,area)){
            InkCut inkCut=new InkCut(contact.id,writer.points.size()-1,fromX,fromY,px,py,contact.major*scale,contact.minor*scale,cut);
            writer.cuts.add(inkCut);erasePreview(writer,inkCut);
        }
    }
    private void geometry(Contact contact,float px,float py,float pressure,boolean first,int source){
        if (contact.raster != null) {
            if (first) {
                contact.delta.rewind();
                contact.delta.addCircle(px, py, contact.paint.getStrokeWidth() / 2, Path.Direction.CW);
                contact.paint.setStyle(Paint.Style.FILL);
                contact.raster.commit(contact.delta, contact.paint, source);
                contact.paint.setStyle(Paint.Style.STROKE);
                contact.delta.rewind();
            } else {
                if (contact.pendingSegments == 0) contact.delta.moveTo(contact.rasterX, contact.rasterY);
                NativeInkRaster.segment(contact.delta, contact.rasterX, contact.rasterY,
                    contact.lastX, contact.lastY, (contact.lastX + px) / 2, (contact.lastY + py) / 2, contact.inkUnit);
                contact.pendingSegments++;
                contact.pendingSource = source;
                contact.pendingTravel += Math.abs(px-contact.lastX) + Math.abs(py-contact.lastY);
            }
            contact.rasterX = first ? px : (contact.lastX + px) / 2;
            contact.rasterY = first ? py : (contact.lastY + py) / 2;
        } else if (contact.brush != null) contact.brush.add(px, py, pressure);
        else if (contact.mode.equals("select") || contact.mode.equals("regionErase")) {
            if (first) contact.path.moveTo(px,py);
            else contact.path.lineTo(px,py);
        }
        contact.lastX = px; contact.lastY = py;
        if (contact.raster == null) return;
        if (first) updateTip(contact);
        else if (contact.dashOn > 0) {
            contact.measure.setPath(contact.delta, false);
            contact.dashDistance += contact.measure.getLength();
            flushStroke(contact);
            contact.paint.setPathEffect(new DashPathEffect(new float[]{contact.dashOn, contact.dashOff}, contact.dashDistance % (contact.dashOn + contact.dashOff)));
        } else if (contact.pendingSegments >= 32 || contact.pendingTravel >= NativeScene.SIZE) flushStroke(contact);
    }
    private void erasePreview(Contact contact,InkCut cut){
        flushStroke(contact);
        if(contact.brush!=null)contact.brush.erase(cut.path,cut.at);
        else if(contact.raster!=null)contact.raster.erase(cut.path,cut.at);
    }
    private void rebuildPreview(Contact contact){
        contact.brush=contact.brushFactory==null?null:contact.brushFactory.get();
        contact.raster=contact.brush==null?new NativeInkRaster(getWidth(),getHeight()):null;
        contact.pendingSegments=0;contact.pendingTravel=0;
        contact.dashDistance=0;contact.tip.rewind();
        if(contact.dashOn>0)contact.paint.setPathEffect(new DashPathEffect(new float[]{contact.dashOn,contact.dashOff},0));
        int next=0;
        for(int i=0;i<contact.points.size();i++){
            geometry(contact,(contact.points.get(i,0)-x)*scale,(contact.points.get(i,1)-y)*scale,contact.points.get(i,2),i==0,i);
            while(next<contact.cuts.size()&&contact.cuts.get(next).at==i)erasePreview(contact,contact.cuts.get(next++));
        }
        if (pending.containsKey(contact.id)) {
            flushStroke(contact);
            // Rebuild the index in lift order after cancelling a concurrent erase.
            liftedByCell.clear();
            pendingOverlays = 0;
            if (contact.brush != null) contact.finishedMasks = contact.brush.finish();
            else contact.finishedMasks = contact.raster.finish(contact.tip, contact.paint, contact.points.size()-1);
            for (Contact lifted : pending.values()) indexLifted(lifted);
        }
        requestRender(contact.bounds);
    }
    private void emit(Contact contact, String phase, boolean complete) {
        int from = contact.mode.equals("erase") && !phase.equals("start") && !phase.equals("cancel") ? contact.sent : 0;
        int to = complete || phase.equals("move") ? contact.points.size() : Math.min(1, contact.points.size());
        int start = from < to ? from : contact.points.size() - 1;
        int end = from < to ? to : start + 1;
        float[][] blocks = contact.points.blocks;
        if (contact.mode.equals("erase")) {
            contact.sent = to;
            if (!phase.equals("start")) contact.sentSequence = contact.nativeSequence;
        }
        String id = contact.id, stamp = contact.token, kind = contact.mode, pointerType = contact.pointerType;
        boolean temporary = contact.palm;
        boolean pressureSamples = contact.pressureSamples, bounded = contact.fence != null;
        float major = contact.major, minor = contact.minor;
        long sequence=contact.nativeSequence;
        List<InkCut> cuts=complete&&contact.mode.equals("pen")?new ArrayList<>(contact.cuts):java.util.Collections.emptyList();
        float originX=x,originY=y,ratio=scale;
        JSObject transform=contact.mode.equals("transform")?new JSObject().put("scale",contact.transformScale).put("dx",contact.dx).put("dy",contact.dy).put("anchorX",contact.anchorX).put("anchorY",contact.anchorY):null;
        // JSON encoding of a long lifted stroke must never occupy the input/UI thread.
        publisher.execute(() -> {
            JSArray points = new JSArray();
            boolean packed = end-start>=64;
            java.nio.ByteBuffer positions = packed
                ? java.nio.ByteBuffer.allocate((end-start)*12).order(java.nio.ByteOrder.LITTLE_ENDIAN)
                : null;
            for (int i = start; i < end; i++) {
                float[] block = blocks[i / StrokePoints.BLOCK];
                int offset = (i % StrokePoints.BLOCK) * 3;
                if(positions==null)points.put(new JSArray(java.util.Arrays.asList(block[offset], block[offset+1], block[offset+2])));
                else positions.putFloat(block[offset]).putFloat(block[offset+1]).putFloat(block[offset+2]);
            }
            JSArray erased=new JSArray();
            for(InkCut cut:cuts)erased.put(new JSObject().put("gesture",cut.gesture).put("at",cut.at).put("width",cut.width/ratio).put("height",cut.height/ratio)
                .put("path",new JSArray(java.util.Arrays.asList(new JSArray(java.util.Arrays.asList(originX+cut.fromX/ratio,originY+cut.fromY/ratio)),new JSArray(java.util.Arrays.asList(originX+cut.toX/ratio,originY+cut.toY/ratio))))));
            JSObject message=new JSObject().put("id",id).put("token",stamp).put("phase",phase).put("points",points)
                .put("bounded", bounded).put("mode",kind).put("palm",temporary).put("width",major).put("height",minor)
                .put("pointerType",pointerType).put("pressureSamples",pressureSamples).put("nativeSequence",sequence).put("transform",transform);
            if(positions!=null)message.put("pointsBinary",android.util.Base64.encodeToString(positions.array(),android.util.Base64.NO_WRAP));
            if(cuts.size()<16)message.put("cuts",erased);
            else message.put("cutsJson",erased.toString());
            events.contact(message);
        });
    }

    synchronized void acknowledgeWritingBounds(String id) {
        for (Contact contact : active.values()) {
            if (!contact.mode.equals("pen") || !contact.id.equals(id)) continue;
            if (contact.sentWritingBounds == null) {
                float x = contact.points.get(0, 0), y = contact.points.get(0, 1);
                contact.sentWritingBounds = new RectF(x, y, x, y);
            }
            contact.waitingForWritingBounds = false;
            publishWritingBounds(contact);
            return;
        }
    }

    private void publishWritingBounds(Contact contact) {
        if (contact.sentWritingBounds == null || contact.waitingForWritingBounds
                || contact.writingBounds.equals(contact.sentWritingBounds)) return;
        long now = android.os.SystemClock.uptimeMillis();
        if (now - contact.writingBoundsSentAt < 32) return;
        contact.writingBoundsSentAt = now;
        contact.waitingForWritingBounds = true;
        contact.sentWritingBounds.set(contact.writingBounds);
        float left = contact.writingBounds.left, top = contact.writingBounds.top;
        float right = contact.writingBounds.right, bottom = contact.writingBounds.bottom;
        String id = contact.id, stamp = contact.token, pointer = contact.pointerType;
        // Only the layout extent crosses the bridge during writing. The path
        // and its pressure samples stay native until the normal lift event.
        publisher.execute(() -> {
            JSArray points = new JSArray();
            points.put(new JSArray(java.util.Arrays.asList(left, top, 0)));
            points.put(new JSArray(java.util.Arrays.asList(right, bottom, 0)));
            events.contact(new JSObject().put("id", id).put("token", stamp).put("phase", "bounds")
                .put("mode", "pen").put("points", points).put("pointerType", pointer));
        });
    }
    synchronized void acknowledge(String id) {
        acknowledge(id,"",false);
    }
    synchronized void acknowledge(String id,String elementId,boolean complete) {
        Contact pendingContact=pending.get(id);NativeSceneView scene=retainedScene.get();
        if(pendingContact!=null&&pendingContact.mode.equals("pen")&&!elementId.isEmpty()&&scene!=null&&!scene.contains(elementId))pendingContact.elementId=elementId;
        else if(pending.remove(id)!=null)invalidateLifted(pendingContact);
        if(complete&&scene!=null)scene.finishErase(id);
        for (Contact contact : active.values()) if (contact.id.equals(id)) {
            contact.awaitingFrame = false;
            float halfWidth=contact.major*scale/2+2,halfHeight=contact.minor*scale/2+2;
            requestRender(new RectF(contact.lastX-halfWidth,contact.lastY-halfHeight,contact.lastX+halfWidth,contact.lastY+halfHeight));
        }
    }
    private void invalidateLifted(Contact contact) {
        unindexLifted(contact);
        if (contact.finishedMasks == null) requestRender(contact.bounds);
        else contact.coverage().invalidateFinished(this::requestRender);
    }
    private void invalidateEraserCursor(Contact contact) {
        float halfWidth = contact.major * scale / 2 + 2;
        float halfHeight = contact.minor * scale / 2 + 2;
        requestRender(new RectF(contact.lastX - halfWidth, contact.lastY - halfHeight,
            contact.lastX + halfWidth, contact.lastY + halfHeight));
    }
    synchronized Map<Long,android.graphics.Bitmap> finishedMasks(String id) {
        Contact contact = pending.get(id);
        return contact == null || !contact.cuts.isEmpty() ? null : contact.finishedMasks;
    }
    synchronized void sceneCommitted(NativeScene.Frame frame) {
        if (frame.upserts.isEmpty() && frame.removed.isEmpty()) return;
        java.util.Iterator<Contact> contacts = pending.values().iterator();
        while (contacts.hasNext()) {
            Contact contact = contacts.next();
            if (frame.upserts.contains(contact.elementId) || frame.removed.contains(contact.elementId)) {
                invalidateLifted(contact);
                contacts.remove();
            }
        }
    }
    private void restorePreview(String gesture){
        liftedCuts.removeIf(cut -> cut.gesture.equals(gesture));
        if(splitInk!=null)splitInk.cancel(gesture);
        List<Contact> writers=new ArrayList<>(active.values());writers.addAll(pending.values());
        for (Contact preview : writers) {
            if (preview.liftedAt > 0) preview.coverage().cancelFinishedErase(gesture, this::requestRender);
            if (preview.cuts.removeIf(cut -> cut.gesture.equals(gesture))) rebuildPreview(preview);
        }
    }
    synchronized void cancel() {
        for (Contact contact : active.values()) cancelContact(contact);
        NativeSceneView scene = retainedScene.get();
        for (Contact contact : pending.values()) {
            if (contact.mode.equals("transform") && scene != null) scene.cancelSelection(contact.id);
            else invalidateLifted(contact);
        }
        active.clear();
        pending.clear();
        liftedByCell.clear();
        pendingOverlays = 0;
        liftedCuts.clear();
        ownedDevices.clear();
    }
    private void cancelContact(Contact contact) {
        NativeSceneView scene = retainedScene.get();
        switch (contact.mode) {
            case "palm": return;
            case "transform":
                if (scene != null) scene.cancelSelection(contact.id);
                break;
            case "erase":
                if (scene != null) scene.cancelErase(contact.id);
                restorePreview(contact.id);
                if (splitInk != null) requestRender(contact.bounds);
                else invalidateEraserCursor(contact);
                break;
            case "pen":
                contact.coverage().invalidateFinished(this::requestRender);
                requestRender(contact.tipDamage);
                break;
            default: requestRender(contact.bounds);
        }
        emit(contact, "cancel", false);
    }
    synchronized void cancelStream(NativeInputStream device) {
        java.util.Iterator<Contact> contacts = active.values().iterator();
        while (contacts.hasNext()) {
            Contact contact = contacts.next();
            if (contact.stream.sameGesture(device)) {
                cancelContact(contact);
                contacts.remove();
            }
        }
        ownedDevices.remove(device);
    }
    synchronized boolean hasNoPreview() {
        return active.isEmpty() && pending.isEmpty() && splitInk == null;
    }
    synchronized boolean hasPreviewIn(int left, int top, int size) {
        // Keep cut processing and lifted contacts on the normal paint path.
        if (splitInk != null || pendingOverlays != 0 || !liftedCuts.isEmpty()
                || liftedByCell.containsKey(NativeScene.key(left / size, top / size))) return true;
        for (Contact contact : active.values()) {
            if (contact.bounds.intersects(left, top, left + size, top + size)) return true;
        }
        return false;
    }
    synchronized void captureCursors(Cursors cursors) {
        cursors.clear();
        for (Contact contact : active.values()) {
            if (contact.mode.equals("erase")) cursors.add(contact.lastX, contact.lastY,
                contact.major * scale / 2, contact.minor * scale / 2, contact.paint);
        }
    }
    private synchronized Integer beginOverlayFrame() {
        captureCursors(overlayCursors);
        return active.isEmpty() && pending.isEmpty() && liftedCuts.isEmpty()
            && (splitInk == null || splitInk.isEmpty()) ? Color.TRANSPARENT : null;
    }
    protected synchronized void paintCanvas(Canvas canvas) {
        captureCursors(directCursors);
        paintCanvas(canvas, directCursors);
    }
    synchronized void paintCanvas(Canvas canvas, Cursors cursors) {
        int scope=canvas.save();
        if (overlayPreview) for(RectF box:blocked)canvas.clipOutRect((box.left-x)*scale,(box.top-y)*scale,(box.right-x)*scale,(box.bottom-y)*scale);
        if(splitInk!=null)splitInk.draw(canvas);
        // Register cuts for all affected cells once, even when this first
        // clip is nowhere near the eraser.
        for (int i = 0; i < liftedCuts.size(); i++) {
            LiftedInkCut cut = liftedCuts.get(i);
            long sequence = ++cutSequence;
            int size = NativeScene.SIZE;
            int right = Math.min((getWidth()-1)/size, (int)Math.floor(cut.bounds.right/size));
            int bottom = Math.min((getHeight()-1)/size, (int)Math.floor(cut.bounds.bottom/size));
            for (int row = Math.max(0, (int)Math.floor(cut.bounds.top/size)); row <= bottom; row++) {
                for (int col = Math.max(0, (int)Math.floor(cut.bounds.left/size)); col <= right; col++) {
                    List<Contact> contacts = liftedByCell.get(NativeScene.key(col, row));
                    if (contacts == null) continue;
                    for (int k = 0; k < contacts.size(); k++) {
                        Contact contact = contacts.get(k);
                        if (contact.liftedAt > cut.liftedThrough) break;
                        if (contact.lastCut == sequence || !RectF.intersects(contact.bounds,cut.bounds)) continue;
                        contact.lastCut = sequence;
                        contact.coverage().eraseFinished(cut.gesture,cut.path,cut.bounds);
                    }
                }
            }
        }
        liftedCuts.clear();
        for (Contact contact : visiblePending(canvas)) {
            if (!canvas.quickReject(contact.bounds, Canvas.EdgeType.AA)) draw(canvas,contact);
        }
        for (Contact contact : active.values()) {
            if (!contact.mode.equals("erase") && !canvas.quickReject(contact.bounds, Canvas.EdgeType.AA)) draw(canvas, contact);
            if (contact.mode.equals("erase") && contact.nativeSequence == 0 && !contact.awaitingFrame && contact.points.size() > contact.sent) {
                contact.awaitingFrame = true; emit(contact, "move", false);
            }
        }
        for (int i = 0; i < cursors.count; i++) {
            Cursors.Cursor cursor = cursors.slots.get(i);
            if (!canvas.quickReject(cursor.area, Canvas.EdgeType.AA)) drawEraser(canvas, cursor.area, cursor.fallback);
        }
        canvas.restoreToCount(scope);
    }
    private void drawEraser(Canvas canvas, RectF eraserRect, Paint fallback) {
        if (eraserPicture == null && !eraserArtFailed) {
            try {
                eraserPicture = com.caverock.androidsvg.SVG.getFromResource(
                    getContext(), R.raw.factory_eraser).renderToPicture(150, 180);
            } catch (com.caverock.androidsvg.SVGParseException error) {
                eraserArtFailed = true;
                android.util.Log.w("NativeInk", "Could not load eraser vector", error);
            }
        }
        if (eraserPicture == null) {
            canvas.drawRoundRect(eraserRect, 6, 6, fallback);
            return;
        }
        // Several damaged tiles can intersect the same cursor. Rasterize the
        // SVG once per cursor size, not once for each tile and motion sample.
        int width = Math.max(1, Math.round(eraserRect.width()));
        int height = Math.max(1, Math.round(eraserRect.height()));
        if (width > 512 || height > 512) {
            canvas.drawPicture(eraserPicture, eraserRect);
            return;
        }
        if (eraserIcon == null || eraserIcon.getWidth() != width || eraserIcon.getHeight() != height) {
            eraserIcon = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
            new Canvas(eraserIcon).drawPicture(eraserPicture, new RectF(0, 0, width, height));
        }
        canvas.drawBitmap(eraserIcon, null, eraserRect, overlaySampling);
    }
    private void draw(Canvas canvas, Contact contact) {
        if (contact.mode.equals("palm") || contact.mode.equals("transform") || contact.mode.equals("erase")) return;
        if ((contact.mode.equals("regionErase") || contact.mode.equals("select")) && contact.points.size() >= 3) {
            canvas.drawPath(contact.path, contact.mode.equals("select") ? selectionFill : regionFill);
        }
        if (contact.brush != null) { contact.brush.draw(canvas, contact.paint); return; }
        if (contact.raster != null) {
            flushStroke(contact);
            contact.raster.draw(canvas, contact.paint, contact.tip, contact.revision,contact.points.size()-1);
            return;
        }
        if (contact.points.size() == 1) canvas.drawPoint(contact.lastX, contact.lastY, contact.paint);
        else canvas.drawPath(contact.path, contact.paint);
    }
}
