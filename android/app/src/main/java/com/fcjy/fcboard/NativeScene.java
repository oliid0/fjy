package com.fcjy.fcboard;

import android.content.Context;
import android.content.res.AssetManager;
import java.io.IOException;
import java.io.InputStream;
import android.graphics.*;
import androidx.core.graphics.PathParser;
import java.util.*;
import org.json.*;

/** Worker-owned canonical scene. Only changed spatial buckets are rasterized;
 * the UI receives retained tiles, never a full board image per erase sample. */
final class NativeScene {
    static final int SIZE = 256;
    private static final java.util.regex.Pattern BACKGROUND_ASSET =
        java.util.regex.Pattern.compile("assets/pattern-(?:[1-9]|1[0-3])-[a-zA-Z0-9_-]+\\.png");
    private final AssetManager assets;

    NativeScene() { this(null); }

    NativeScene(AssetManager assets) {
        this.assets = assets;
        rasterClear.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.CLEAR));
    }

    static final class Cut {
        final String gesture;final long sequence;final Path path;final RectF bounds;
        Cut(String gesture,long sequence,Path path,RectF bounds){this.gesture=gesture;this.sequence=sequence;this.path=path;this.bounds=bounds;}
    }

    static long key(int x,int y) { return ((long)x<<32)|(y&0xffffffffL); }
    static final class Part {
        Bitmap pixels;
        boolean published;
        private Canvas eraseCanvas;
        void erase(Tile tile, Path path, Paint clear) {
            Bitmap target = writable();
            if (eraseCanvas == null) {
                eraseCanvas = new Canvas(target);
                eraseCanvas.translate(-tile.x, -tile.y);
            }
            eraseCanvas.drawPath(path, clear);
        }
        Bitmap writable() {
            if (published) {
                pixels = pixels.copy(Bitmap.Config.ARGB_8888,true);
                eraseCanvas = null;
                published = false;
            }
            return pixels;
        }
        void restore(Bitmap backup) {
            eraseCanvas = null;
            pixels = backup;
            published = true;
        }
        final boolean ink;
        Bitmap share() {
            published = true;
            return pixels;
        }
        final long through;
        Part(boolean ink,long through) { this(ink,through,Bitmap.createBitmap(SIZE,SIZE,Bitmap.Config.ARGB_8888)); }
        Part(boolean ink,long through,Bitmap pixels) { this.ink=ink;this.through=through;this.pixels=pixels; }
    }
    static final class Tile {
        final int x,y;
        final List<Part> parts=new ArrayList<>();
        private Bitmap composite;
        Tile(int x,int y) { this.x=x;this.y=y; }
        Bitmap pixels() {
            if (parts.size() == 1) return parts.get(0).pixels;
            if (composite == null) composite = Bitmap.createBitmap(SIZE,SIZE,Bitmap.Config.ARGB_8888);
            return composite;
        }
        Tile snapshot(long through) {
            // A writer can land before an older erase is acknowledged. Once
            // both layers have the same erase cutoff, retain only their pixels.
            // The worker's composite is private (snapshots receive a copy).
            if (parts.size() > 1 && composite != null && allInkThrough(through)) {
                parts.clear();
                parts.add(new Part(true, through, composite));
                composite = null;
            }
            Tile copy = new Tile(x,y);
            for (Part part : parts) {
                Part layer = new Part(part.ink, Math.max(part.through, through), part.share());
                layer.published = true;
                copy.parts.add(layer);
            }
            // A single-layer tile is already the final image. Both owners
            // detach on their first write. Only a multilayer composite is copied.
            if (parts.size() > 1) copy.composite = pixels().copy(Bitmap.Config.ARGB_8888,true);
            return copy;
        }
        private boolean allInkThrough(long through) {
            for (Part part : parts) if (!part.ink || part.through > through) return false;
            return true;
        }
        void compose() { compose(null); }
        void compose(Rect damage) {
            if (parts.size() <= 1) return;
            Canvas canvas = new Canvas(pixels());
            if (damage != null && !canvas.clipRect(damage)) return;
            canvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR);
            for(Part part:parts) canvas.drawBitmap(part.pixels,0,0,null);
        }
    }
    static final class Frame {
        final Map<Long,Tile> tiles=new HashMap<>();
        final Map<Long,Rect> eraseDamage=new HashMap<>();
        final Set<String> upserts=new HashSet<>(),removed=new HashSet<>();
        final Map<Long,Bitmap> selected=new HashMap<>();
        final Map<Long,Tile> selectedIdle=new HashMap<>();
        RectF selectionBounds;
        String selectionThrough="",selectionKey="";
        boolean reset;
        Matrix reprojectCuts;
        Bitmap background;
        int backgroundColor=Color.TRANSPARENT;
        int backgroundOpacity = 255;
        boolean backgroundChanged;
        long eraseThrough;
        long rasterizedNodes;
    }
    private static float[] coordinates(String encoded, int stride) {
        byte[] bytes = android.util.Base64.decode(encoded, android.util.Base64.NO_WRAP);
        if (bytes.length % (stride * 4) != 0) throw new IllegalArgumentException("Invalid native ink coordinates");
        float[] values = new float[bytes.length / 4];
        java.nio.ByteBuffer.wrap(bytes).order(java.nio.ByteOrder.LITTLE_ENDIAN).asFloatBuffer().get(values);
        for (float v : values) if (!Float.isFinite(v)) throw new IllegalArgumentException("Invalid native ink coordinate");
        return values;
    }

    // First presentation normally has native coverage masks. Keep curve
    // samples and only expand visible groups on subsequent vector redraws.
    private static final class Brush {
        static final int STRIDE = 24 * 3;
        final float[] data;
        final float angle, aspect, unit;
        final double dash, cycle;
        final double[] offsets;
        final RectF[] groups;
        Brush(JSONObject brush) throws JSONException {
            data = coordinates(brush.getString("samples"), 3);
            angle = (float)Math.toDegrees(brush.optDouble("angle", 0));
            unit = (float)brush.optDouble("unit", 1);
            if (!Float.isFinite(angle) || !Float.isFinite(unit) || unit <= 0 || data.length == 0) {
                throw new IllegalArgumentException("Invalid brush geometry");
            }
            aspect = brush.optDouble("aspect", .5) == 1 ? 1 : .5f;
            dash = brush.optDouble("dash", 0);
            cycle = dash + brush.optDouble("gap", 0);
            double distance = brush.optDouble("offset", 0);
            groups = new RectF[(data.length + STRIDE - 1) / STRIDE];
            offsets = cycle > 0 ? new double[groups.length] : null;
            for (int g = 0; g < groups.length; g++) {
                RectF box = groups[g] = new RectF();
                if (offsets != null) offsets[g] = distance;
                int start = g * STRIDE, end = Math.min(data.length, start + STRIDE);
                for (int i = Math.max(0, start - 3); i < end; i += 3) {
                    float x = data[i], y = data[i+1], r = data[i+2] / 2;
                    if (r < 0) throw new IllegalArgumentException("Invalid brush width");
                    // RectF.union ignores zero-area rectangles. Include the
                    // tapered endpoint even if its radius reaches zero.
                    float extent = Math.max(r, unit / 64);
                    box.union(x-extent, y-extent, x+extent, y+extent);
                    if (offsets != null && i >= start && i > 0) {
                        distance += Math.hypot(x - data[i-3], y - data[i-2]);
                    }
                }
            }
        }
        boolean visible(double distance) {
            return offsets == null || ((distance % cycle) + cycle) % cycle <= dash;
        }
    }
    private static final class Node {
        String id,order;
        boolean ink,inline;
        long through;
        RectF bounds, maskExtent;
        Path path,nib,clip;
        Brush stroke;
        Matrix transform;
        Paint geometry;
        Shader pigment;
        int alpha, solidColor;
        Bitmap image;
        Map<Long,Bitmap> inputMasks;
        final List<Long> cells=new ArrayList<>();
        Node(JSONObject value,long received) throws JSONException {
            id=value.getString("id"); order=value.getString("order"); ink=value.getBoolean("ink");inline=value.optBoolean("inline",false);
            through=value.optLong("through",-1);if(through<0) through=value.optLong("inkBirth",received);
            JSONArray box=value.getJSONArray("bounds");bounds=new RectF(number(box,0),number(box,1),number(box,2),number(box,3));
            if(id.isEmpty()||!Float.isFinite(bounds.left+bounds.top+bounds.right+bounds.bottom)) throw new IllegalArgumentException("Invalid native scene bounds");
            if(value.has("bitmap")) { image=bitmap(value.getString("bitmap")); return; }
            JSONObject brush=value.optJSONObject("brush");
            if (value.has("strokePoints")) {
                float[] points = coordinates(value.getString("strokePoints"), 2);
                if (points.length == 0) throw new IllegalArgumentException("Empty native ink stroke");
                path = new Path();
                float px=points[0], py=points[1];
                path.moveTo(px,py);
                boolean centerline=value.optBoolean("centerline");
                float unit = (float)value.optDouble("inkUnit", 1);
                float fromX = px, fromY = py;
                boolean nibTail=!centerline && !value.optString("nib","").isEmpty();
                int end=points.length-(nibTail?2:0);
                for (int i=2;i<end;i+=2) {
                    float x=points[i], y=points[i+1];
                    if (centerline) path.lineTo(x,y);
                    else {
                        float endX = (px+x)/2, endY = (py+y)/2;
                        NativeInkRaster.segment(path, fromX, fromY, px, py, endX, endY, unit);
                        fromX = endX;
                        fromY = endY;
                    }
                    px=x;py=y;
                }
                if (!nibTail) path.lineTo(px,py);
            } else if(brush!=null){
                stroke = new Brush(brush);
            }else path=PathParser.createPathFromPathData(value.getString("path"));
            if(path==null && stroke==null) throw new IllegalArgumentException("Invalid native stroke path");
            JSONArray at=value.getJSONArray("transform"); transform=new Matrix();
            transform.setTranslate(-number(at,2),-number(at,3));transform.postRotate((float)Math.toDegrees(number(at,4)));transform.postTranslate(number(at,0),number(at,1));
            RectF rendered = new RectF();
            if (stroke != null) {
                RectF transformedGroup = new RectF();
                for (RectF group : stroke.groups) {
                    transform.mapRect(transformedGroup, group);
                    rendered.union(transformedGroup);
                }
            } else {
                path.transform(transform);
                path.computeBounds(rendered,true);
            }
            String end=value.optString("nib","");
            if(!end.isEmpty()) { nib=PathParser.createPathFromPathData(end);if(nib==null)throw new IllegalArgumentException("Invalid nib path");nib.transform(transform); }
            JSONArray frame=value.optJSONArray("clip");
            if(frame!=null) { clip=new Path();float x=number(frame,0),y=number(frame,1);clip.addRoundRect(new RectF(x,y,x+number(frame,2),y+number(frame,3)),number(frame,4),number(frame,4),Path.Direction.CW); }
            int color=Color.parseColor(value.getString("color"));double opacity=value.getDouble("opacity");
            if(!Double.isFinite(opacity)||opacity<0||opacity>1)throw new IllegalArgumentException("Invalid native stroke opacity");
            alpha=Math.round((float)opacity*Color.alpha(color));
            geometry=new Paint(Paint.ANTI_ALIAS_FLAG);geometry.setColor(Color.WHITE);geometry.setStrokeCap(Paint.Cap.ROUND);geometry.setStrokeJoin(Paint.Join.ROUND);
            float width=(float)value.optDouble("strokeWidth",0);
            geometry.setStyle(width>0?Paint.Style.STROKE:Paint.Style.FILL);geometry.setStrokeWidth(width);
            if(width>0)rendered.inset(-width/2,-width/2);
            if(nib!=null){RectF endBounds=new RectF();nib.computeBounds(endBounds,true);rendered.union(endBounds);}
            bounds.union(rendered);
            JSONArray dash=value.optJSONArray("dashes");
            if(dash!=null) { float[] values=new float[dash.length()];for(int i=0;i<values.length;i++)values[i]=number(dash,i);geometry.setPathEffect(new DashPathEffect(values,(float)value.optDouble("dashOffset",0))); }
            JSONObject gradient=value.optJSONObject("gradient");
            if (alpha != 255 || gradient != null) maskExtent = rendered;
            if(gradient==null) solidColor=color;
            else {
                JSONArray coordinates=gradient.getJSONArray("coordinates"),colors=gradient.getJSONArray("colors"),positions=gradient.getJSONArray("positions");
                int[] stops=new int[colors.length()];float[] offsets=new float[stops.length];
                for(int i=0;i<stops.length;i++){stops[i]=Color.parseColor(colors.getString(i));offsets[i]=number(positions,i);}
                pigment=new LinearGradient(number(coordinates,0),number(coordinates,1),number(coordinates,2),number(coordinates,3),stops,offsets,Shader.TileMode.CLAMP);
            }
        }
    }
    private final Map<String,Node> nodes=new HashMap<>();
    private final Map<Long,Tile> rasterTiles=new HashMap<>();
    private long rasterizedNodes;
    private final Map<Long,TreeMap<String,Node>> buckets=new HashMap<>();
    private final Bitmap mask=Bitmap.createBitmap(SIZE,SIZE,Bitmap.Config.ALPHA_8);
    private final Canvas maskCanvas = new Canvas(mask);
    private final Matrix tileTransform = new Matrix();
    private final Matrix gradientTransform = new Matrix();
    private final Paint inkPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint nibPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint maskColor = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF maskExtent = new RectF();
    private final Rect maskBounds = new Rect();
    private final Rect fullMask = new Rect(0, 0, SIZE, SIZE);
    private final Paint imagePaint=new Paint(Paint.ANTI_ALIAS_FLAG|Paint.FILTER_BITMAP_FLAG);
    private int width,height;
    private float zoom=1,scrollX,scrollY;
    private String viewport="";
    private Set<String> selection=new HashSet<>();
    private final Map<Long,Bitmap> selectionPixels=new HashMap<>();
    private final Map<Long,Tile> selectionIdleTiles=new HashMap<>();
    // Only worker-owned single layers can be restored without replay or an
    // extra bitmap. The display's idle snapshot can receive unconfirmed cuts.
    private final Map<Long,Tile> beforeSelection = new HashMap<>();
    private long reconciledThrough,rasterEraseThrough;
    private final Paint rasterClear=new Paint(Paint.ANTI_ALIAS_FLAG);
    static float number(JSONArray input,int index)throws JSONException { float result=(float)input.getDouble(index);if(!Float.isFinite(result))throw new IllegalArgumentException("Invalid native scene number");return result; }
    static Bitmap bitmap(String data) {
        if(!data.startsWith("data:image/png;base64,"))throw new IllegalArgumentException("Invalid native scene bitmap");
        byte[] bytes=android.util.Base64.decode(data.substring(22),android.util.Base64.DEFAULT);
        Bitmap result=BitmapFactory.decodeByteArray(bytes,0,bytes.length);
        if(result==null)throw new IllegalArgumentException("Cannot decode native scene bitmap");return result;
    }
    private Bitmap decodeBackground(String source) {
        // Vite can inline small factory patterns in the same PNG data format
        // as scene bitmaps. All external references stay inside the APK.
        if (source.startsWith("data:image/png;base64,") && source.length() < 131072) {
            return bitmap(source);
        }
        if (assets == null || !BACKGROUND_ASSET.matcher(source).matches()) {
            throw new IllegalArgumentException("Invalid native board pattern");
        }
        try (InputStream input = assets.open("public/" + source)) {
            Bitmap result = BitmapFactory.decodeStream(input);
            if (result == null) throw new IllegalArgumentException("Cannot decode native board pattern");
            return result;
        } catch (IOException missing) {
            throw new IllegalArgumentException("Cannot access native board pattern", missing);
        }
    }

    private void unindex(Node node,Set<Long> dirty) {
        for(long key:node.cells){TreeMap<String,Node> bucket=buckets.get(key);if(bucket!=null){bucket.remove(node.order+"\u0000"+node.id);if(bucket.isEmpty())buckets.remove(key);}dirty.add(key);}node.cells.clear();
    }
    private void index(Node node,Set<Long> dirty) {
        RectF box=new RectF(node.bounds);box.offset(scrollX,scrollY);box.left*=zoom;box.top*=zoom;box.right*=zoom;box.bottom*=zoom;box.inset(-2,-2);
        int left=Math.max(0,(int)Math.floor(box.left/SIZE)),top=Math.max(0,(int)Math.floor(box.top/SIZE));
        int right=Math.min((width-1)/SIZE,(int)Math.floor(box.right/SIZE)),bottom=Math.min((height-1)/SIZE,(int)Math.floor(box.bottom/SIZE));
        for(int row=top;row<=bottom;row++)for(int col=left;col<=right;col++){
            long key=key(col,row);
            if (node.inputMasks != null && !node.inputMasks.containsKey(key)) continue;
            buckets.computeIfAbsent(key,k->new TreeMap<>()).put(node.order+"\u0000"+node.id,node);node.cells.add(key);dirty.add(key);
        }
    }
    private final Path visibleStamps = new Path(), ellipse = new Path();
    private final Matrix stampPosition = new Matrix();
    private void addBrushStamp(Brush brush, float x, float y, float width) {
        if (width <= 0) return;
        float rx = width / 2, ry = rx * brush.aspect;
        if (brush.angle == 0) {
            visibleStamps.addOval(x-rx, y-ry, x+rx, y+ry, Path.Direction.CW);
        } else {
            ellipse.rewind();
            ellipse.addOval(-rx, -ry, rx, ry, Path.Direction.CW);
            stampPosition.setRotate(brush.angle);
            stampPosition.postTranslate(x, y);
            visibleStamps.addPath(ellipse, stampPosition);
        }
    }
    private void drawPaths(Node node, Canvas canvas, Paint paint) {
        if (node.clip != null) canvas.clipPath(node.clip);
        Brush stroke = node.stroke;
        if (stroke == null) canvas.drawPath(node.path, paint);
        else {
            int save = canvas.save();
            canvas.concat(node.transform);
            visibleStamps.rewind();
            float[] samples = stroke.data;
            for (int g = 0; g < stroke.groups.length; g++) {
                if (canvas.quickReject(stroke.groups[g], Canvas.EdgeType.AA)) continue;
                int start = g * Brush.STRIDE, end = Math.min(samples.length, start + Brush.STRIDE);
                double offset = stroke.offsets == null ? 0 : stroke.offsets[g];
                if (start == 0 && stroke.visible(offset)) {
                    addBrushStamp(stroke, samples[0], samples[1], samples[2]);
                }
                for (int i = Math.max(3, start); i < end; i += 3) {
                    float x = samples[i-3], y = samples[i-2], width = samples[i-1];
                    float dx = samples[i] - x, dy = samples[i+1] - y;
                    float endWidth = samples[i+2];
                    if (stroke.aspect == 1 && stroke.offsets == null) {
                        if (i == start) addBrushStamp(stroke, x, y, width);
                        NativeBrush.roundSegment(visibleStamps, x, y, width, samples[i], samples[i+1], endWidth);
                        continue;
                    }
                    double length = Math.hypot(dx, dy);
                    int steps = NativeBrush.stampSteps(stroke.unit, width, endWidth, length);
                    for (int step = 1; step <= steps; step++) {
                        float t = (float)step / steps;
                        if (stroke.visible(offset + length * t)) {
                            addBrushStamp(stroke, x + dx * t, y + dy * t, width + (endWidth - width) * t);
                        }
                    }
                    offset += length;
                }
            }
            // Draw coverage once so adjacent segments share the same opacity.
            canvas.drawPath(visibleStamps, paint);
            canvas.restoreToCount(save);
        }
        if (node.nib != null) {
            nibPaint.set(paint);
            nibPaint.setStyle(Paint.Style.FILL);
            nibPaint.setPathEffect(null);
            canvas.drawPath(node.nib, nibPaint);
        }
    }

    private void draw(Node node, Tile tile, Canvas target) {
        rasterizedNodes++;
        tileTransform.setTranslate(scrollX, scrollY);
        tileTransform.postScale(zoom, zoom);
        tileTransform.postTranslate(-tile.x, -tile.y);
        if (node.image != null || (node.inputMasks == null && node.pigment == null && node.alpha == 255)) {
            int save = target.save();
            target.concat(tileTransform);
            if (node.image != null) {
                target.drawBitmap(node.image, null, node.bounds, imagePaint);
            } else {
                inkPaint.set(node.geometry);
                inkPaint.setColor(node.solidColor);
                drawPaths(node, target, inkPaint);
            }
            target.restoreToCount(save);
            return;
        }

        Bitmap coverage = mask;
        if (node.inputMasks != null) {
            coverage = node.inputMasks.get(key(tile.x / SIZE, tile.y / SIZE));
            if (coverage == null) return;
            maskBounds.set(fullMask);
        } else {
            // A short translucent stroke used to clear and blend 256x256
            // pixels on every replay. The transformed path includes the round
            // stroke radius and nib. Keep a fringe for antialiasing.
            tileTransform.mapRect(maskExtent, node.maskExtent);
            maskExtent.inset(-2, -2);
            maskExtent.roundOut(maskBounds);
            if (!maskBounds.intersect(0, 0, SIZE, SIZE)) return;
            // Keep the same horizontal sampling origin for gradients and
            // align solid spans so blending retains its full-tile rounding.
            maskBounds.left = node.pigment == null ? maskBounds.left & ~15 : 0;
            maskBounds.right = node.pigment == null ? (maskBounds.right + 15) & ~15 : SIZE;
            int saved = maskCanvas.save();
            maskCanvas.clipRect(maskBounds);
            maskCanvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR);
            maskCanvas.concat(tileTransform);
            drawPaths(node, maskCanvas, node.geometry);
            maskCanvas.restoreToCount(saved);
        }
        if (node.pigment == null) {
            maskColor.setColor(node.solidColor);
            maskColor.setAlpha(node.alpha);
            if (node.inputMasks != null || maskBounds.equals(fullMask)) {
                target.drawBitmap(coverage, null, fullMask, maskColor);
                return;
            }
            int save = target.save();
            target.clipRect(maskBounds);
            target.drawBitmap(coverage, null, fullMask, maskColor);
            target.restoreToCount(save);
            return;
        }
        gradientTransform.set(node.transform);
        gradientTransform.postConcat(tileTransform);
        node.pigment.setLocalMatrix(gradientTransform);
        maskColor.setColor(Color.WHITE);
        maskColor.setAlpha(node.alpha);
        maskColor.setShader(new ComposeShader(node.pigment, new BitmapShader(coverage,
            Shader.TileMode.CLAMP, Shader.TileMode.CLAMP), PorterDuff.Mode.DST_IN));
        target.drawRect(maskBounds, maskColor);
        maskColor.setShader(null);
    }
    private Map<Long, Rect> eraseRaster(List<Cut> samples,long through){
        Map<Long, Rect> changed = new HashMap<>();
        Rect cutPixels = new Rect();
        for(Cut cut:samples){
            if(cut.sequence<=rasterEraseThrough||cut.sequence>through)continue;
            cut.bounds.roundOut(cutPixels);
            int left=Math.max(0,(int)Math.floor(cut.bounds.left/SIZE)),top=Math.max(0,(int)Math.floor(cut.bounds.top/SIZE));
            int right=Math.min((width-1)/SIZE,(int)Math.floor(cut.bounds.right/SIZE)),bottom=Math.min((height-1)/SIZE,(int)Math.floor(cut.bounds.bottom/SIZE));
            for(int row=top;row<=bottom;row++)for(int col=left;col<=right;col++){
                long cell=key(col,row);Tile tile=rasterTiles.get(cell);if(tile==null)continue;
                boolean touched = false;
                for(Part part:tile.parts){
                    if(!part.ink||cut.sequence<=part.through)continue;
                    part.erase(tile, cut.path, rasterClear);
                    touched = true;
                }
                if (touched) {
                    Rect damage = changed.computeIfAbsent(cell, ignored -> new Rect());
                    damage.union(Math.max(0, cutPixels.left - tile.x - 1), Math.max(0, cutPixels.top - tile.y - 1),
                        Math.min(SIZE, cutPixels.right - tile.x + 1), Math.min(SIZE, cutPixels.bottom - tile.y + 1));
                }
            }
        }
        return changed;
    }
    private Tile rasterTile(long key, TreeMap<String,Node> bucket, boolean omitSelected) {
        Tile tile = new Tile((int)(key >> 32) * SIZE,(int)key * SIZE);
        if (bucket == null) return tile;
        Part part = null;
        Canvas canvas = null;
        for (Node node : bucket.values()) {
            if (node.inline || (omitSelected && selection.contains(node.id))) continue;
            long through = Math.max(node.through, reconciledThrough);
            if (part == null || part.ink != node.ink || (part.ink && part.through != through)) {
                part = new Part(node.ink, through);
                tile.parts.add(part);
                canvas = new Canvas(part.pixels);
            }
            draw(node, tile, canvas);
        }
        return tile;
    }
    Frame synchronize(JSONObject data,float scale,long received,List<Cut> eraseSamples) throws JSONException {
        return synchronize(data, scale, received, eraseSamples, Collections.emptyMap());
    }
    Frame synchronize(JSONObject data,float scale,long received,List<Cut> eraseSamples,Map<String,Map<Long,Bitmap>> masks) throws JSONException {
        Frame frame=new Frame();frame.eraseThrough=data.optLong("eraseThrough",0);Set<Long> dirty=new HashSet<>(),rebuild=new HashSet<>();
        Map<Long,List<Node>> additions=new HashMap<>();long previousDraws=rasterizedNodes;
        // The bootstrap snapshot predates input accepted while its worker was starting.
        long authoritative=viewport.isEmpty()?0:received;
        float nextZoom=(float)data.getDouble("zoom")*scale,nextX=(float)data.getDouble("scrollX"),nextY=(float)data.getDouble("scrollY");
        int nextWidth=Math.max(1,Math.round((float)data.getDouble("width")*scale)),nextHeight=Math.max(1,Math.round((float)data.getDouble("height")*scale));
        if(!Float.isFinite(nextZoom+nextX+nextY)||nextZoom<=0)throw new IllegalArgumentException("Invalid native scene viewport");
        String nextView=nextWidth+":"+nextHeight+":"+nextZoom+":"+nextX+":"+nextY;
        frame.reset=data.optBoolean("reset")||!nextView.equals(viewport);
        if (data.optBoolean("reset")) {
            reconciledThrough = rasterEraseThrough = 0;
            nodes.clear(); buckets.clear(); rasterTiles.clear();
        } else if (frame.reset && !viewport.isEmpty()) {
            // A camera move can finish before vector clipping. The pending
            // eraser footprints belong to this board in scene coordinates.
            frame.reprojectCuts = new Matrix();
            frame.reprojectCuts.setScale(nextZoom / zoom, nextZoom / zoom);
            frame.reprojectCuts.postTranslate((nextX - scrollX) * nextZoom, (nextY - scrollY) * nextZoom);
        }
        if(frame.reset){selectionPixels.clear();selectionIdleTiles.clear();rasterTiles.clear();viewport=nextView;width=nextWidth;height=nextHeight;zoom=nextZoom;scrollX=nextX;scrollY=nextY;buckets.clear();for(Node node:nodes.values()){node.cells.clear();index(node,dirty);}}
        Set<String> selected=new HashSet<>();JSONArray selectedIds=data.optJSONArray("selectionIds");
        if(selectedIds!=null)for(int i=0;i<selectedIds.length();i++)selected.add(selectedIds.getString(i));
        boolean enteringSelection=selection.isEmpty()&&!selected.isEmpty();
        boolean selectionChanged=!selected.equals(selection);
        if(selectionChanged){
            // Like FocusSelectionView's retained background/selection bitmap,
            // only cells whose membership changed need to move between layers.
            // Selecting a small object must not replay all distant board ink.
            Set<String> changed=new HashSet<>(selection);changed.addAll(selected);
            for(String id:changed)if(selection.contains(id)!=selected.contains(id)){
                Node node=nodes.get(id);if(node!=null){dirty.addAll(node.cells);rebuild.addAll(node.cells);}
            }
            selection=selected;
        }
        JSONArray selectionBox=data.optJSONArray("selectionBounds");
        if(!selection.isEmpty()&&selectionBox!=null)frame.selectionBounds=new RectF((number(selectionBox,0)+scrollX)*zoom,(number(selectionBox,1)+scrollY)*zoom,(number(selectionBox,2)+scrollX)*zoom,(number(selectionBox,3)+scrollY)*zoom);
        frame.selectionThrough=data.optString("selectionThrough","");frame.selectionKey=data.optString("selectionKey","");
        JSONArray removed=data.getJSONArray("removals"),updates=data.getJSONArray("nodes");
        for(int i=0;i<updates.length();i++)frame.eraseThrough=Math.max(frame.eraseThrough,updates.getJSONObject(i).optLong("through",0));
        Set<String> erasureRemovals=new HashSet<>();JSONArray erased=data.optJSONArray("erasureRemovals");
        if(erased!=null)for(int i=0;i<erased.length();i++)erasureRemovals.add(erased.getString(i));
        boolean rasterErasure=!frame.reset&&!selectionChanged&&selection.isEmpty()&&frame.eraseThrough>rasterEraseThrough;
        boolean completeSweep=false;for(Cut cut:eraseSamples)if(cut.sequence==frame.eraseThrough)completeSweep=true;
        rasterErasure&=completeSweep;
        for(int i=0;rasterErasure&&i<updates.length();i++){
            JSONObject value=updates.getJSONObject(i);Node old=nodes.get(value.getString("id"));long through=value.optLong("through",0);
            if(!value.optBoolean("ink")||value.has("bitmap")||(through<=0 && !(through<0 && old==null))||through>frame.eraseThrough||(old!=null&&(!old.ink||old.image!=null)))rasterErasure=false;
        }
        for(int i=0;rasterErasure&&i<removed.length();i++){
            String id=removed.getString(i);Node old=nodes.get(id);
            if(!erasureRemovals.contains(id)||(old!=null&&(!old.ink||old.image!=null)))rasterErasure=false;
        }
        // HCanvas retains the raster and clears the actual sweep. The canonical
        // vector/index still receives every fragment, but unchanged dense ink in
        // the same tile never needs replay solely to confirm that same erasure.
        Map<Long, Rect> erasedCells = rasterErasure ? eraseRaster(eraseSamples,frame.eraseThrough) : Collections.emptyMap();
        Set<Long> vectorCells = rasterErasure ? new HashSet<>() : dirty;
        dirty.addAll(erasedCells.keySet());
        for(int i=0;i<removed.length();i++){String id=removed.getString(i);Node old=nodes.remove(id);if(old!=null){if(!rasterErasure)rebuild.addAll(old.cells);unindex(old,vectorCells);}frame.removed.add(id);}
        for(int i=0;i<updates.length();i++){
            JSONObject update=updates.getJSONObject(i);frame.eraseThrough=Math.max(frame.eraseThrough,update.optLong("through",0));
            Node old = nodes.get(update.getString("id"));
            // Resending an existing stroke (e.g. a viewport redraw) does not
            // make it newer than an unacknowledged physical eraser sweep.
            long birth = old != null && old.ink ? old.through : authoritative;
            Node node = new Node(update, birth);
            nodes.put(node.id, node);
            if (old == null && !frame.reset && node.ink && node.image == null && node.nib == null && node.clip == null) {
                node.inputMasks = masks.get(node.id);
            }
            boolean fragment = rasterErasure && update.optLong("through",-1) > 0;
            if(old!=null){if(!rasterErasure)rebuild.addAll(old.cells);unindex(old,vectorCells);}
            index(node,fragment ? vectorCells : dirty);frame.upserts.add(node.id);
            for(long cell:node.cells){
                if(fragment)continue;
                TreeMap<String,Node> bucket=buckets.get(cell);
                if(old==null&&!frame.reset&&bucket.lastEntry().getValue()==node&&!rebuild.contains(cell))additions.computeIfAbsent(cell,k->new ArrayList<>()).add(node);
                else rebuild.add(cell);
            }
        }
        if (rasterErasure) {
            for (long cell : vectorCells) {
                if (!buckets.containsKey(cell)) dirty.add(cell);
            }
            // Fragments may arrive after a simultaneous pen in the same delta.
            // Append only if the new ink is still the top layer in scene order.
            for (Map.Entry<Long,List<Node>> entry : additions.entrySet()) {
                List<Node> appended = entry.getValue();
                Node first = appended.get(0);
                if (buckets.get(entry.getKey()).tailMap(first.order+"\u0000"+first.id).size() != appended.size()) {
                    rebuild.add(entry.getKey());
                }
            }
        }
        if(data.has("background")){frame.background=bitmap(data.getString("background"));frame.backgroundChanged=true;}
        else if (data.has("backgroundColor")) {
            frame.backgroundColor = Color.parseColor(data.getString("backgroundColor"));
            frame.backgroundChanged = true;
            JSONObject pattern = data.optJSONObject("backgroundPattern");
            if (pattern != null) {
                frame.background = decodeBackground(pattern.getString("source"));
                double opacity = pattern.getDouble("opacity");
                if (!Double.isFinite(opacity) || opacity < 0 || opacity > 1) {
                    throw new IllegalArgumentException("Invalid native board pattern opacity");
                }
                frame.backgroundOpacity = (int)Math.round(255 * opacity);
            }
        }
        // Versions through this watermark already contain their vector erasure.
        // They can share one retained ink part; keeping a 256x256 ARGB bitmap
        // for every old contact sequence makes rapid write/erase allocate layers
        // without bound. Newer ink keeps its birth sequence for pending sweeps.
        reconciledThrough=Math.max(reconciledThrough,frame.eraseThrough);
        // The last composited tile already has the exact idle stacking order.
        // Keep it when the only change is lifting a selection for a transform.
        boolean reuseIdle = enteringSelection && !frame.reset && updates.length()==0 &&
            removed.length()==0 && erasedCells.isEmpty() && frame.selectionBounds!=null;
        boolean deselect = selectionChanged && selection.isEmpty() && !frame.reset &&
            updates.length() == 0 && removed.length() == 0 && erasedCells.isEmpty();
        if (frame.reset) beforeSelection.clear();
        for(long key:dirty){
            Tile tile=rasterTiles.get(key);List<Node> appended=additions.get(key);
            Tile prior = beforeSelection.remove(key);
            if (deselect && prior != null) {
                rasterTiles.put(key, prior);
                frame.tiles.put(key, prior.snapshot(reconciledThrough));
                continue;
            }
            if (reuseIdle && tile != null) {
                selectionIdleTiles.put(key, tile.snapshot(reconciledThrough));
                if (tile.parts.size() == 1) beforeSelection.put(key, tile);
            }
            boolean erasedOnly = rasterErasure && tile != null && appended == null && !rebuild.contains(key) && buckets.containsKey(key);
            if (erasedOnly) {
                Rect patch = erasedCells.get(key);
                tile.compose(patch);
                if (patch != null) {
                    patch.offset(tile.x, tile.y);
                    frame.eraseDamage.put(key, patch);
                }
            }
            else if(tile!=null&&!frame.reset&&!rebuild.contains(key)&&appended!=null){
                // HCanvas's retained bitmap behavior: append only new topmost
                // ink. Older vectors are rasterized again only for real edits,
                // erasure, reordering or a viewport change.
                Canvas canvas = null;
                Part target = null;
                for(Node node:appended){
                    if(selection.contains(node.id)||node.inline)continue;
                    long through=Math.max(node.through,reconciledThrough);
                    Part part=tile.parts.isEmpty()?null:tile.parts.get(tile.parts.size()-1);
                    if(part==null||part.ink!=node.ink||(part.ink&&Math.max(part.through,reconciledThrough)!=through)){part=new Part(node.ink,through);tile.parts.add(part);}
                    if (target != part) {
                        target = part;
                        canvas = new Canvas(part.writable());
                    }
                    draw(node,tile,canvas);
                }
            }else{
                tile = rasterTile(key, buckets.get(key), true);
            }
            if (!erasedOnly) tile.compose();
            if (tile.parts.isEmpty()) {
                rasterTiles.remove(key);
                // The empty entry retires the displayed tile and carries its damage.
                frame.tiles.put(key, tile);
            } else {
                rasterTiles.put(key, tile);
                // The display owns its layers and detaches shared pixels on CLEAR.
                frame.tiles.put(key, tile.snapshot(reconciledThrough));
            }
        }
        if(frame.selectionBounds==null){selectionPixels.clear();selectionIdleTiles.clear();beforeSelection.clear();}
        else for(long cell:dirty){
            selectionPixels.remove(cell);
            if (!reuseIdle) selectionIdleTiles.remove(cell);
            TreeMap<String,Node> bucket=buckets.get(cell);if(bucket==null)continue;
            Tile tile=null;Canvas canvas=null;
            for(Node node:bucket.values())if(selection.contains(node.id)){
                if(tile==null){tile=new Tile((int)(cell>>32)*SIZE,(int)cell*SIZE);canvas=new Canvas(tile.pixels());}
                draw(node,tile,canvas);
            }
            if(tile!=null){
                selectionPixels.put(cell,tile.pixels());
                // Idle selection preserves the actual interleaved scene order.
                // Only an active transform lifts selected pixels into a preview.
                if (reuseIdle && selectionIdleTiles.containsKey(cell)) continue;
                Tile idle = rasterTile(cell, bucket, false);
                idle.compose();
                // Only the display thread mutates this published idle tile.
                // Future worker frames replace its reference.
                selectionIdleTiles.put(cell, idle);
            }
        }
        frame.selected.putAll(selectionPixels);frame.selectedIdle.putAll(selectionIdleTiles);
        // The worker now owns composited board pixels. Future transforms,
        // selections and viewport changes rasterize the canonical vectors.
        for (String id : frame.upserts) nodes.get(id).inputMasks = null;
        rasterEraseThrough=Math.max(rasterEraseThrough,frame.eraseThrough);
        frame.rasterizedNodes=rasterizedNodes-previousDraws;
        return frame;
    }
}

/** UI-owned retained layers. CLEAR operates on ink parts only, preserving
 * locked strokes and every interleaved image/text/object in its actual order. */
final class NativeSceneView extends NativeCanvasView {
    private final Map<Long, List<NativeScene.Cut>> pendingCuts = new HashMap<>();
    private final Map<Long,NativeScene.Tile> tiles=new HashMap<>();
    private final Set<String> elements=new HashSet<>();
    private final List<NativeScene.Cut> cuts=new ArrayList<>();
    private final Map<Long,List<NativeScene.Cut>> cutsByCell = new HashMap<>();
    private final Map<String,Map<NativeScene.Part,Bitmap>> backups=new HashMap<>();
    private final Paint clear=new Paint(Paint.ANTI_ALIAS_FLAG),image=new Paint(Paint.FILTER_BITMAP_FLAG);
    private Bitmap background;
    private final Paint backgroundPaint = new Paint(Paint.FILTER_BITMAP_FLAG);
    private final Rect backgroundBounds = new Rect();
    private int backgroundColor=Color.TRANSPARENT;
    private long sequence;
    private Map<Long,Bitmap> selected=new HashMap<>();
    private Map<Long,NativeScene.Tile> selectedIdle=new HashMap<>();
    private RectF selectionBounds;
    private final Matrix selectionMatrix=new Matrix();
    private final Paint selectionPaint=new Paint(Paint.ANTI_ALIAS_FLAG);
    private String selectionGesture="",selectionKey="";
    private volatile String transformableSelection;
    synchronized boolean canTransform(){return selectionBounds!=null&&!selected.isEmpty();}
    boolean canTransform(String key){return key.equals(transformableSelection);}
    private final Rect tileDestination = new Rect();
    private final Rect visibleTiles = new Rect();
    private final RectF selectionCoverage = new RectF();
    private final RectF oldSelection = new RectF(), newSelection = new RectF();

    synchronized void transformSelection(String gesture,float scale,float dx,float dy,float anchorX,float anchorY){
        if(!canTransform())return;
        selectionMatrix.mapRect(oldSelection, selectionCoverage);
        selectionGesture=gesture;selectionMatrix.setScale(scale,scale,anchorX,anchorY);selectionMatrix.postTranslate(dx,dy);
        repaintSelection();
    }
    synchronized void cancelSelection(String gesture){
        if (!selectionGesture.equals(gesture)) return;
        selectionMatrix.mapRect(oldSelection, selectionCoverage);
        selectionGesture="";selectionMatrix.reset();
        repaintSelection();
    }
    private void repaintSelection() {
        selectionMatrix.mapRect(newSelection, selectionCoverage);
        // A large jump leaves the intervening tiles unchanged.
        oldSelection.inset(-7, -7);
        newSelection.inset(-7, -7);
        requestRender(oldSelection);
        requestRender(newSelection);
    }

    private volatile NativeInkView input;
    void setInput(NativeInkView view) {
        NativeInkView previous = input;
        if (previous == view) return;
        input = view;
        if ((previous != null && !previous.hasNoPreview()) ||
                (view != null && !view.hasNoPreview())) requestRender();
    }
    boolean hasInput(NativeInkView view){return input==view;}
    NativeInkView input(){return input;}
    private boolean hasFrame;
    private volatile long sceneVersion;
    private final NavigableMap<Long,Runnable> presentation = new TreeMap<>();
    @Override protected long sceneVersion() { return sceneVersion; }
    @Override protected boolean frameReady(){return hasFrame;}
    @Override protected void onFramePosted(long version){
        List<Runnable> callbacks;
        synchronized (presentation) {
            Map<Long,Runnable> shown = presentation.headMap(version, true);
            if (shown.isEmpty()) return;
            callbacks = new ArrayList<>(shown.values());
            shown.clear();
        }
        post(() -> callbacks.forEach(Runnable::run));
    }
    NativeSceneView(Context context){this(context,null);}
    NativeSceneView(Context context,java.util.concurrent.ScheduledExecutorService work){
        super(context,work);setFocusable(false);setClickable(false);clear.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.CLEAR));
    }
    synchronized long sequence(){return sequence;}
    synchronized List<NativeScene.Cut> erasureSamples(long through){
        if (through <= 0) return Collections.emptyList();
        List<NativeScene.Cut> result=new ArrayList<>();
        for(NativeScene.Cut cut:cuts){if(cut.sequence>through)break;result.add(cut);}
        return result;
    }
    synchronized boolean contains(String id){return elements.contains(id);}
    void apply(NativeScene.Frame frame) {
        apply(frame, null);
    }
    void apply(NativeScene.Frame frame, Runnable presented) {
        long version = ++sceneVersion;
        if (presented != null) {
            synchronized (presentation) { presentation.put(version, presented); }
        }
        install(frame);
        if (frame.reset) replaceSceneFrame();
        else if (presented != null) requestRender(new RectF(0, 0, 1, 1));
        NativeInkView preview = input();
        if (preview != null) preview.sceneCommitted(frame);
    }
    private synchronized void install(NativeScene.Frame frame){
        boolean repaintAll=frame.reset||frame.backgroundChanged;
        boolean selectionChanged = !repaintAll &&
            (!selectionKey.equals(frame.selectionKey) || !selectionGesture.isEmpty());
        if (selectionChanged) selectionMatrix.mapRect(oldSelection, selectionCoverage);
        if (frame.reset) {
            tiles.clear(); pendingCuts.clear(); elements.clear();
            if (frame.reprojectCuts != null) {
                cutsByCell.clear();
                for (Map<NativeScene.Part,Bitmap> saved : backups.values()) saved.clear();
                for (int i = 0; i < cuts.size(); i++) {
                    NativeScene.Cut prior = cuts.get(i);
                    Path path = new Path();
                    prior.path.transform(frame.reprojectCuts, path);
                    RectF bounds = new RectF();
                    path.computeBounds(bounds, true);
                    NativeScene.Cut projected = new NativeScene.Cut(prior.gesture, prior.sequence, path, bounds);
                    cuts.set(i, projected);
                    indexCut(projected);
                }
            } else if (hasFrame) {
                cuts.clear(); cutsByCell.clear(); backups.clear();
            }
        }
        hasFrame=true;
        Map<Long,NativeScene.Tile> previousIdle = selectedIdle;
        selected=frame.selected;selectedIdle=frame.selectedIdle;selectionBounds=frame.selectionBounds;selectionKey=frame.selectionKey;
        transformableSelection=selectionBounds!=null&&!selected.isEmpty()?selectionKey:null;
        selectionCoverage.setEmpty();
        if (selectionBounds != null) selectionCoverage.set(selectionBounds);
        for (long cell : selected.keySet()) {
            int x = (int)(cell >> 32) * NativeScene.SIZE, y = (int)cell * NativeScene.SIZE;
            selectionCoverage.union(x, y, x + NativeScene.SIZE, y + NativeScene.SIZE);
        }
        if(selectionGesture.equals(frame.selectionThrough)||selectionBounds==null){selectionGesture="";selectionMatrix.reset();}
        if (frame.backgroundChanged) {
            background = frame.background;
            backgroundColor = frame.backgroundColor;
            backgroundPaint.setAlpha(frame.backgroundOpacity);
        }
        elements.removeAll(frame.removed);elements.addAll(frame.upserts);
        for(Map.Entry<Long,NativeScene.Tile> entry:frame.tiles.entrySet()){
            NativeScene.Tile tile=entry.getValue(),retired=tiles.get(entry.getKey());
            // A replaced tile part can never be drawn again. Keeping its backup
            // across every geometry reply retains entire obsolete bitmap generations.
            pendingCuts.remove(entry.getKey());
            NativeScene.Tile retiredIdle = previousIdle.get(entry.getKey());
            for (Map<NativeScene.Part,Bitmap> saved : backups.values()) {
                if (retired != null) saved.keySet().removeAll(retired.parts);
                if (retiredIdle != null && retiredIdle != selectedIdle.get(entry.getKey())) {
                    saved.keySet().removeAll(retiredIdle.parts);
                }
            }
            List<NativeScene.Cut> localCuts = cutsByCell.get(entry.getKey());
            if (localCuts != null) for (NativeScene.Cut cut : localCuts)
                if (cut.sequence > frame.eraseThrough) queueCut(entry.getKey(),cut);
            if (tile.parts.isEmpty()) tiles.remove(entry.getKey());
            else tiles.put(entry.getKey(), tile);
        }
        if (frame.eraseThrough > 0) retireCuts(cut -> cut.sequence <= frame.eraseThrough);
        if (android.os.Build.VERSION.SDK_INT >= 29 && android.os.Trace.isEnabled()) {
            android.os.Trace.setCounter("Fcboard scene objects", elements.size());
        }
        if (frame.reset) return;  // apply() submits the complete replacement once.
        if(repaintAll)requestRender();
        else {
            // The committed frame already invalidates changed scene cells.
            // Keep old and new handles separate even when the object crossed
            // the whole display in a single event.
            if (selectionChanged) {
                selectionMatrix.mapRect(newSelection, selectionCoverage);
                if (!oldSelection.isEmpty()) {
                    oldSelection.inset(-7, -7);
                    requestRender(oldSelection);
                }
                if (!newSelection.isEmpty()) {
                    newSelection.inset(-7, -7);
                    requestRender(newSelection);
                }
            }
            for (Map.Entry<Long, NativeScene.Tile> entry : frame.tiles.entrySet()) {
                Rect patch = frame.eraseDamage.get(entry.getKey());
                if (patch == null) requestTileRender(entry.getValue());
                else requestRender(new RectF(patch));
            }
        }
    }
    private void retireCuts(java.util.function.Predicate<NativeScene.Cut> predicate) {
        cuts.removeIf(predicate);
        cutsByCell.values().removeIf(local -> { local.removeIf(predicate); return local.isEmpty(); });
    }
    private void queueCut(long key, NativeScene.Cut cut) {
        pendingCuts.computeIfAbsent(key, ignored -> new ArrayList<>()).add(cut);
    }

    private void paintCuts(long cell, List<NativeScene.Cut> pending) {
        NativeScene.Tile tile = tiles.get(cell);
        NativeScene.Tile idle = selectedIdle.get(cell);
        if ((tile == null && idle == null) || pending == null) return;
        NativeScene.Tile origin = tile == null ? idle : tile;
        RectF bounds = new RectF();
        for (NativeScene.Cut cut : pending) {
            bounds.union(cut.bounds);
            if (tile != null) clear(tile, cut);
            if (idle != null) clear(idle, cut);
        }
        Rect damage = new Rect();
        bounds.offset(-origin.x, -origin.y);
        bounds.inset(-1, -1);
        bounds.roundOut(damage);
        if (tile != null) tile.compose(damage);
        if (idle != null) idle.compose(damage);
    }

    private synchronized void paintPendingCuts(long cell) {
        List<NativeScene.Cut> pending = pendingCuts.remove(cell);
        if (pending != null) paintCuts(cell, pending);
    }

    private void clear(NativeScene.Tile tile,NativeScene.Cut cut){
        for(NativeScene.Part part:tile.parts){
            if(!part.ink||cut.sequence<=part.through)continue;
            Map<NativeScene.Part,Bitmap> saved=backups.get(cut.gesture);
            if (saved != null && !saved.containsKey(part)) {
                saved.put(part, part.share());
            }
            part.erase(tile, cut.path, clear);
        }
    }
    static Path sweep(float x1,float y1,float x2,float y2,float width,float height){
        float left = Math.min(x1, x2) - width / 2, right = Math.max(x1, x2) + width / 2;
        float top = Math.min(y1, y2) - height / 2, bottom = Math.max(y1, y2) + height / 2;
        Path path = new Path();
        if (x1 == x2 || y1 == y2) {
            path.addRect(left, top, right, bottom, Path.Direction.CW);
        } else if ((x2 > x1) == (y2 > y1)) {
            path.moveTo(left, top);
            path.lineTo(left + width, top);
            path.lineTo(right, bottom - height);
            path.lineTo(right, bottom);
            path.lineTo(right - width, bottom);
            path.lineTo(left, top + height);
            path.close();
        } else {
            path.moveTo(right, top);
            path.lineTo(right, top + height);
            path.lineTo(left + width, bottom);
            path.lineTo(left, bottom);
            path.lineTo(left, bottom - height);
            path.lineTo(right - width, top);
            path.close();
        }
        return path;
    }

    synchronized long erase(String gesture,float x1,float y1,float x2,float y2,float width,float height){
        Path path = sweep(x1, y1, x2, y2, width, height);
        RectF bounds = new RectF();
        path.computeBounds(bounds,true);
        long result = enqueueErase(gesture, path, bounds);
        requestRender(bounds);
        return result;
    }

    synchronized long enqueueErase(String gesture, Path path, RectF bounds){
        backups.computeIfAbsent(gesture,k->new IdentityHashMap<>());
        NativeScene.Cut cut=new NativeScene.Cut(gesture,++sequence,path,bounds);cuts.add(cut);
        indexCut(cut);
        return sequence;
    }

    private void indexCut(NativeScene.Cut cut) {
        RectF bounds = cut.bounds;
        int left=Math.max(0,(int)Math.floor(bounds.left/NativeScene.SIZE)),top=Math.max(0,(int)Math.floor(bounds.top/NativeScene.SIZE));
        int right=Math.min((getWidth()-1)/NativeScene.SIZE,(int)Math.floor(bounds.right/NativeScene.SIZE)),bottom=Math.min((getHeight()-1)/NativeScene.SIZE,(int)Math.floor(bounds.bottom/NativeScene.SIZE));
        for(int row=top;row<=bottom;row++)for(int col=left;col<=right;col++){long key=NativeScene.key(col,row);cutsByCell.computeIfAbsent(key, ignored -> new ArrayList<>()).add(cut);
            if(tiles.containsKey(key) || selectedIdle.containsKey(key)) queueCut(key, cut);}
    }
    synchronized void finishErase(String gesture){backups.remove(gesture);}
    synchronized void cancelErase(String gesture){
        pendingCuts.forEach(this::paintCuts);
        pendingCuts.clear();
        Map<NativeScene.Part,Bitmap> saved=backups.remove(gesture);
        retireCuts(cut->cut.gesture.equals(gesture));
        if (saved != null) {
            for (NativeScene.Tile tile : tiles.values()) restore(tile, saved);
            for (NativeScene.Tile tile : selectedIdle.values()) restore(tile, saved);
        }
    }
    private void restore(NativeScene.Tile tile, Map<NativeScene.Part,Bitmap> saved) {
        boolean restored = false;
        for (NativeScene.Part part : tile.parts) {
            Bitmap backup = saved.get(part);
            if (backup == null) continue;
            part.restore(backup);
            restored = true;
            // Rebase other still-pending gestures on the restored pixels.
            for (Map<NativeScene.Part,Bitmap> pending : backups.values()) pending.remove(part);
        }
        if (!restored) return;
        List<NativeScene.Cut> localCuts = cutsByCell.get(NativeScene.key(tile.x / NativeScene.SIZE, tile.y / NativeScene.SIZE));
        if (localCuts != null) for (NativeScene.Cut cut : localCuts) clear(tile, cut);
        tile.compose();
        requestTileRender(tile);
    }
    private final NativeInkView.Cursors cursors = new NativeInkView.Cursors();
    @Override public int baseColor() { return backgroundColor; }
    @Override public boolean inputWaiting() {
        NativeInkView preview = input;
        return preview != null && preview.inputWaiting();
    }
    @Override public boolean isBlank(int column, int row) {
        if (background != null || !selectionGesture.isEmpty()) return false;
        long cell = NativeScene.key(column, row);
        if (tiles.containsKey(cell) || selectedIdle.containsKey(cell) || pendingCuts.containsKey(cell)) return false;
        NativeInkView preview = input;
        int x = column * NativeScene.SIZE, y = row * NativeScene.SIZE;
        return !cursors.intersects(x, y, NativeScene.SIZE)
            && (preview == null || !preview.hasPreviewIn(x, y, NativeScene.SIZE));
    }
    @Override protected Integer beginFrame() {
        NativeInkView preview = input;
        if (preview == null) cursors.clear();
        else preview.captureCursors(cursors);
        return uniformColor();
    }
    @Override protected void paintFrame(Canvas canvas) {
        paintScene(canvas);
        NativeInkView preview = input;
        if (preview != null) preview.paintCanvas(canvas, cursors);
    }
    Integer uniformColor() {
        NativeInkView preview = input;
        return background == null && tiles.isEmpty() && selected.isEmpty() && selectedIdle.isEmpty() &&
            (preview == null || preview.hasNoPreview()) ? backgroundColor : null;
    }
    @Override protected void paintCanvas(Canvas canvas){
        paintScene(canvas);
        NativeInkView preview=input;
        if(preview!=null)preview.paintCanvas(canvas);
    }
    private void paintScene(Canvas canvas){
        canvas.drawColor(backgroundColor, PorterDuff.Mode.SRC);
        if (background != null) {
            backgroundBounds.set(0, 0, getWidth(), getHeight());
            canvas.drawBitmap(background, null, backgroundBounds, backgroundPaint);
        }
        if (!canvas.getClipBounds(visibleTiles)) return;
        int size = NativeScene.SIZE;
        for (int row = Math.max(0, visibleTiles.top) / size; row <= (visibleTiles.bottom - 1) / size; row++) {
            for (int col = Math.max(0, visibleTiles.left) / size; col <= (visibleTiles.right - 1) / size; col++) {
                long cell = NativeScene.key(col, row);
                // Each output tile processes only the sweeps needed to paint its clip.
                paintPendingCuts(cell);
                NativeScene.Tile shown = selectionGesture.isEmpty() ? selectedIdle.get(cell) : null;
                if (shown == null) shown = tiles.get(cell);
                if (shown == null || shown.parts.isEmpty()) continue;
                tileDestination.set(shown.x, shown.y, shown.x + size, shown.y + size);
                canvas.drawBitmap(shown.pixels(), null, tileDestination, image);
            }
        }
        if (selectionGesture.isEmpty() || selectionBounds == null) return;
        int saved = canvas.save();
        canvas.concat(selectionMatrix);
        // The clip is now in the selection's original coordinates. Look up
        // only source cells contributing to this output tile.
        if (canvas.getClipBounds(visibleTiles)) {
            int right = Math.min(visibleTiles.right, (int)Math.ceil(selectionCoverage.right));
            int bottom = Math.min(visibleTiles.bottom, (int)Math.ceil(selectionCoverage.bottom));
            for (int row = Math.max(0, visibleTiles.top) / size; row * size < bottom; row++) {
                for (int col = Math.max(0, visibleTiles.left) / size; col * size < right; col++) {
                    Bitmap pixels = selected.get(NativeScene.key(col, row));
                    if (pixels == null) continue;
                    tileDestination.set(col * size, row * size, (col + 1) * size, (row + 1) * size);
                    canvas.drawBitmap(pixels, null, tileDestination, image);
                }
            }
        }
        canvas.restoreToCount(saved);
        selectionMatrix.mapRect(newSelection, selectionBounds);
        selectionPaint.setStyle(Paint.Style.STROKE);
        selectionPaint.setColor(Color.rgb(22,182,241));
        selectionPaint.setStrokeWidth(2);
        canvas.drawRect(newSelection, selectionPaint);
        selectionPaint.setStyle(Paint.Style.FILL);
        canvas.drawCircle(newSelection.left, newSelection.top, 5, selectionPaint);
        canvas.drawCircle(newSelection.left, newSelection.bottom, 5, selectionPaint);
        canvas.drawCircle(newSelection.right, newSelection.top, 5, selectionPaint);
        canvas.drawCircle(newSelection.right, newSelection.bottom, 5, selectionPaint);
    }
}
