package com.fcjy.fcboard;

import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;

/** Factory brush geometry with retained native coverage; no growing path replay. */
final class NativeBrush {
    private static final class Node {
        final float x, y, width;
        Node(float x, float y, float width) { this.x = x; this.y = y; this.width = width; }
    }
    private final float unit, base, variation;
    private final boolean simulatePressure;
    private final boolean hard, nib;
    private final NativeInkRaster raster;
    private final Paint geometry = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path tail = new Path();
    private final Path body = new Path();
    private long revision, tailRevision = -1;
    private Node first, previous, current, source;
    private float lastWidth, lastVelocity;
    private int nodes;
    private boolean finished;
    NativeBrush(float width, float unit, float variation, boolean simulatePressure) {
        this(width, unit, variation, simulatePressure, 8192, 8192);
    }
    NativeBrush(float width, float unit, float variation, boolean simulatePressure, int viewportWidth, int viewportHeight) {
        this(width, unit, variation, simulatePressure, viewportWidth, viewportHeight, false, false);
    }
    NativeBrush(float width, float unit, float variation, boolean simulatePressure, int viewportWidth, int viewportHeight, boolean hard, boolean nib) {
        raster = new NativeInkRaster(viewportWidth, viewportHeight); geometry.setStyle(Paint.Style.FILL);
        this.unit = unit; this.base = hard ? width : width * 4 / 3 + 3 * unit;
        this.variation = Math.max(0, Math.min(50, variation)) / 50;
        this.simulatePressure = simulatePressure;
        this.hard = hard; this.nib = nib;
    }
    float maximumRadius() {
        if (hard) return Math.max(unit / 4, base * (simulatePressure ? 1 : 1.88f)) / 2;
        float pressure = simulatePressure ? 1 : 1 + .135f * variation;
        return Math.max(unit, base * (1 + .4f * variation) * pressure) / 2;
    }
    private static Node mid(Node a, Node b) { return new Node((a.x+b.x)/2, (a.y+b.y)/2, (a.width+b.width)/2); }
    private int pending, erasedThrough = -1;
    private float travel;
    private void flush() {
        if (pending == 0) return;
        raster.commit(body, geometry, Math.max(0, nodes - 2));
        body.rewind();
        pending = 0;
        travel = 0;
    }
    void add(float x, float y, float pressure) {
        if (current != null) travel += Math.abs(x-current.x) + Math.abs(y-current.y);
        revision++;
        // Commit the preceding quadratic once, keeping the last one provisional
        // so pointer-up can taper its width to zero without replaying the prefix.
        if (nodes > 1) source = curve(null, source, previous, current, nodes == 2);
        if (hard) {
            float target = simulatePressure ? base : base * (.12f + 1.76f * Math.max(0, Math.min(1, pressure)));
            lastWidth = nodes == 0 ? target : lastWidth + (target - lastWidth) * .45f;
        } else {
            float factor = simulatePressure ? 1 :
                1 + ((float)Math.sqrt(Math.max(0, Math.min(1, pressure))) * .9f - .45f) * variation * .3f;
            float maximum = 1 + .4f * variation;
            if (nodes == 0) lastWidth = base * maximum * factor;
            else {
                float velocity = (float)Math.hypot(x-current.x, y-current.y) / unit * .02f;
                float weighted = velocity * .6f + lastVelocity * .4f;
                float minimum = Math.max(.08f, 1 - .92f * variation);
                float target = maximum - (maximum-minimum) * (float)Math.pow(Math.min(1, Math.max(0, weighted*4)), .6);
                lastWidth += (base*target*factor-lastWidth) * (variation*.6f+.3f);
                lastVelocity = velocity;
            }
        }
        previous = current; current = new Node(x, y, Math.max(hard ? unit / 4 : unit, Math.max(base*.08f, lastWidth))); nodes++;
        if (nodes == 1) { first = source = current; stamp(null, current); }
        pending++;
        // The first curve finalized after an erasure can still belong to
        // the pre-erase tip. Clip it independently from the later samples.
        if (nodes - 2 <= erasedThrough || pending >= 32 || travel >= NativeScene.SIZE) flush();
    }
    java.util.Map<Long,android.graphics.Bitmap> finish() {
        flush();
        finished = true;
        revision++;
        updateTail();
        return raster.finish(tail, geometry, nodes-1);
    }
    NativeInkRaster coverage() { return raster; }
    void erase(Path path,int through){
        flush();
        erasedThrough = through;
        raster.erase(path,through);
    }
    private void stamp(Path target, Node node) {
        stamp(target, node.x, node.y, node.width);
    }
    private void stamp(Path target, float x, float y, float width) {
        if (width <= 0) return;
        float rx = width/2, ry = hard ? rx : width/4;
        if (target == null) {
            target = body;
        }
        target.addOval(x-rx, y-ry, x+rx, y+ry, Path.Direction.CW);
    }
    static int stampSteps(float unit, float startWidth, float endWidth, double length) {
        float spacing = Math.min(2 * unit, Math.max(unit / 4, Math.min(startWidth, endWidth) / 4));
        return (int)Math.min(4096, Math.floor(length / spacing) + 1);
    }
    // The envelope of a linearly varying round nib is the convex hull
    // of its endpoint discs. Keep the same winding as addCircle(CW).
    static void roundSegment(Path path, float x, float y, float width,
            float endX, float endY, float endWidth) {
        float r = width / 2, endRadius = endWidth / 2;
        float dx = endX - x, dy = endY - y;
        double distance = Math.hypot(dx, dy);
        if (distance > Math.abs(endRadius - r)) {
            float ux = (float)(dx / distance), uy = (float)(dy / distance);
            float along = (float)((r - endRadius) / distance);
            float across = (float)Math.sqrt(Math.max(0, 1 - along * along));
            float ax = along * ux + across * uy, ay = along * uy - across * ux;
            float bx = along * ux - across * uy, by = along * uy + across * ux;
            path.moveTo(x + r * ax, y + r * ay);
            path.lineTo(endX + endRadius * ax, endY + endRadius * ay);
            path.lineTo(endX + endRadius * bx, endY + endRadius * by);
            path.lineTo(x + r * bx, y + r * by);
            path.close();
        }
        if (endRadius > 0) path.addCircle(endX, endY, endRadius, Path.Direction.CW);
    }
    private void line(Path target, Node a, Node b) {
        if (hard) {
            Path path = target == null ? body : target;
            if (path.isEmpty() && a.width > 0) path.addCircle(a.x, a.y, a.width / 2, Path.Direction.CW);
            roundSegment(path, a.x, a.y, a.width, b.x, b.y, b.width);
            return;
        }
        int steps = stampSteps(unit, a.width, b.width, Math.hypot(b.x-a.x,b.y-a.y));
        for (int i=1;i<=steps;i++) {
            float t=(float)i/steps;
            stamp(target, a.x+(b.x-a.x)*t, a.y+(b.y-a.y)*t, a.width+(b.width-a.width)*t);
        }
    }
    private Node curve(Path target, Node from, Node before, Node last, boolean first) {
        Node end = mid(before,last), control = first ? mid(before,end) : before, cursor = from;
        if (!first && NativeInkRaster.sharpTurn(before.x - from.x, before.y - from.y,
                end.x - before.x, end.y - before.y, unit)) {
            line(target, from, before);
            line(target, before, end);
            return end;
        }
        // Maximum quadratic-to-chord error for n equal intervals is bend / (4*n*n).
        double bend = Math.hypot(from.x - 2*control.x + end.x, from.y - 2*control.y + end.y);
        int steps = Math.max(1, Math.min(4096, (int)Math.ceil(Math.sqrt(bend / unit))));
        for(int i=1;i<=steps;i++) {
            float t=(float)i/steps,a=1-t;
            Node next=new Node(a*a*from.x+2*a*t*control.x+t*t*end.x, a*a*from.y+2*a*t*control.y+t*t*end.y,
                from.width+(end.width-from.width)*t);
            line(target,cursor,next); cursor=next;
        }
        return end;
    }
    private void updateTail() {
        if (tailRevision != revision) {
            tail.rewind();
            if (nodes > 1) {
                // Match factoryBrushWidths. Taper only on lift, never shorten a live contact.
                boolean taper = finished && (!hard || (nib && nodes >= 3 &&
                    (nodes == 3 || Math.hypot(current.x-first.x, current.y-first.y) >= 30 * unit)));
                Node tip=taper ? new Node(current.x,current.y,0) : current;
                Node end=curve(tail,source,previous,tip,nodes==2); line(tail,end,tip);
            }
            tailRevision = revision;
        }
    }
    void draw(Canvas canvas, Paint paint) {
        if (nodes == 0 || paint.getAlpha() == 0) return;
        flush();
        updateTail();
        raster.draw(canvas, paint, tail, revision, nodes-1);
    }
}
