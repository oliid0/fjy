package com.fcjy.fcboard;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.os.Bundle;
import android.view.MotionEvent;
import android.view.View;
import android.view.accessibility.AccessibilityNodeInfo;
import com.getcapacitor.JSObject;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** A retained Android ruler. The editor only receives completed changes. */
final class NativeStraightedges extends View {
    interface Ink {
        boolean accepts(MotionEvent event, int pointer, float x, float y);
        void sample(MotionEvent event, int pointer, int action, float x, float y, float cosine, float sine);
        void cancel(NativeInputStream contact);
    }

    private enum Action { MOVE, ROTATE, RESIZE, DELETE, TOP, BOTTOM }
    private static final int ROTATE_LEFT = 0x1000000, ROTATE_RIGHT = 0x1000001;
    private static final int SHRINK = 0x1000002, EXTEND = 0x1000003;
    private static final float HEIGHT = 120, TICK = 8.4f, INCH_TICK = 2.54f * TICK, ZERO = 15;
    private static final int MAX_TICKS = 300;
    private static final String[] SCALE_NUMBERS = new String[MAX_TICKS / 10 + 1];
    static {
        for (int i = 0; i < SCALE_NUMBERS.length; i++) SCALE_NUMBERS[i] = Integer.toString(i);
    }
    private final View web;
    private final Consumer<JSObject> events;
    private final Ink ink;
    private final List<Ruler> rulers = new ArrayList<>();
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF viewport = new RectF();
    private final List<RectF> covered = new ArrayList<>();
    private final int[] location = new int[2], webLocation = new int[2];
    private float cssScale = 1, zoom = 1, originX, originY, palmThreshold = 36;
    private boolean enabled, palmEnabled;
    private String owner = "", scope = "";
    private String rotateLabel = "", sizeLabel = "", deleteLabel = "";
    private Drag drag;
    private int revision;

    private static final class Ruler {
        final String id, version, layout;
        final float size, unit, density, minimum, maximum;
        final int color;
        float x, y, width, angle;
        int pending;
        boolean deleting;

        Ruler(JSONObject value) throws JSONException {
            id = value.getString("id");
            version = value.getString("version");
            layout = value.optString("layout");
            x = coordinate(value, "x"); y = coordinate(value, "y");
            width = coordinate(value, "width"); angle = coordinate(value, "angle");
            size = coordinate(value, "size"); unit = coordinate(value, "unit");
            density = coordinate(value, "density");
            minimum = coordinate(value, "minimum"); maximum = coordinate(value, "maximum");
            if (width <= 0 || size <= 0 || unit <= 0 || density <= 0 || minimum <= 0 || maximum < minimum) {
                throw new IllegalArgumentException("Invalid ruler geometry");
            }
            color = Color.parseColor(value.getString("color"));
        }

        float buttonX(Action button) {
            int index = button == Action.DELETE ? 0 : button == Action.ROTATE ? 1 : 2;
            if (layout.equals("side")) return width + 30 * unit;
            if (layout.equals("bottom")) return width / 2 + (index - 1) * Math.max(width / 3, 48 * unit);
            return index == 0 ? 24 : width - (index == 1 ? 84 : 24);
        }

        float buttonY(Action button) {
            int index = button == Action.DELETE ? 0 : button == Action.ROTATE ? 1 : 2;
            if (layout.equals("side")) return (24 + index * 48) * unit;
            return HEIGHT + (layout.equals("bottom") ? 30 * unit : 30);
        }
    }

    private static final class Drag {
        final Ruler ruler;
        final Action action;
        final NativeInputStream contact;
        final float x, y, angle, width, startX, startY;
        final float pivotX, pivotY, startAngle;
        float startAlong;
        int hundredths = -1;
        String measurement = "";

        Drag(Ruler ruler, Action action, MotionEvent event, int pointer, float px, float py) {
            this.ruler = ruler; this.action = action; contact = new NativeInputStream(event, pointer);
            x = ruler.x; y = ruler.y; angle = ruler.angle; width = ruler.width;
            startX = px; startY = py;
            float sine = sin(angle), cosine = cos(angle), centerX = sizeX(), centerY = HEIGHT / 2 * ruler.size;
            pivotX = x + centerX * cosine - centerY * sine;
            pivotY = y + centerX * sine + centerY * cosine;
            startAngle = bearing(pivotX, pivotY, px, py);
        }

        private float sizeX() { return width / 2 * ruler.size; }
        boolean line() { return action == Action.TOP || action == Action.BOTTOM; }
        float edge() { return action == Action.TOP ? 0 : HEIGHT; }
    }

    NativeStraightedges(Context context, View web, Ink ink, Consumer<JSObject> events) {
        super(context);
        this.web = web; this.ink = ink; this.events = events;
        setFocusable(true);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_YES);
        setVisibility(GONE);
    }

    String owner() { return owner; }

    void replace(JSONObject update) throws JSONException {
        String nextOwner = update.getString("owner"), nextScope = update.getString("scope");
        JSONArray values = update.getJSONArray("rulers");
        if (values.length() == 0 && !nextOwner.equals(owner)) return;
        float nextScale = web.getWidth() / coordinate(update, "viewportWidth");
        if (!(nextScale > 0) || !Float.isFinite(nextScale)) throw new IllegalStateException("Ruler viewport not ready");
        float nextZoom = coordinate(update, "zoom");
        float nextX = coordinate(update, "x"), nextY = coordinate(update, "y");
        if (nextZoom <= 0) throw new IllegalArgumentException("Invalid ruler zoom");
        boolean keep = owner.equals(nextOwner) && scope.equals(nextScope);
        if (!keep || zoom != nextZoom || cssScale != nextScale || originX != nextX || originY != nextY) cancel();
        List<Ruler> next = new ArrayList<>();
        for (int i = 0; i < values.length(); i++) {
            Ruler ruler = new Ruler(values.getJSONObject(i));
            Ruler previous = keep ? find(ruler.id) : null;
            if (previous != null && previous.version.equals(ruler.version)
                && (previous.pending != 0 || drag != null && drag.ruler == previous)) next.add(previous);
            else next.add(ruler);
        }
        if (drag != null && !next.contains(drag.ruler)) cancel();
        rulers.clear(); rulers.addAll(next);
        owner = nextOwner; scope = nextScope; cssScale = nextScale; zoom = nextZoom;
        originX = nextX; originY = nextY;
        JSONArray clip = update.getJSONArray("clip");
        viewport.set((float)clip.getDouble(0), (float)clip.getDouble(1), (float)clip.getDouble(2), (float)clip.getDouble(3));
        rotateLabel = update.getString("rotate"); sizeLabel = update.getString("size"); deleteLabel = update.getString("delete");
        setContentDescription(update.getString("label"));
        setVisibility(rulers.isEmpty() ? GONE : VISIBLE);
        postInvalidateOnAnimation();
    }

    void prepareInput(boolean interactive, boolean palmEnabled, float palmThreshold, List<RectF> blocked) {
        boolean changed = enabled != interactive || !covered.equals(blocked);
        enabled = interactive;
        this.palmEnabled = palmEnabled; this.palmThreshold = palmThreshold;
        if (changed) { covered.clear(); covered.addAll(blocked); }
        if (!enabled) cancel();
        if (changed && !rulers.isEmpty()) postInvalidateOnAnimation();
    }

    void settle(String scope, String id, int request, JSONObject snapshot) throws JSONException {
        Ruler current = this.scope.equals(scope) ? find(id) : null;
        if (current == null || current.pending != request) return;
        int index = rulers.indexOf(current);
        if (snapshot == null) rulers.remove(index);
        else rulers.set(index, new Ruler(snapshot));
        setVisibility(rulers.isEmpty() ? GONE : VISIBLE);
        postInvalidateOnAnimation();
    }

    private Ruler find(String id) {
        for (Ruler ruler : rulers) if (ruler.id.equals(id)) return ruler;
        return null;
    }

    private void locate() {
        getLocationInWindow(location); web.getLocationInWindow(webLocation);
    }

    boolean contains(MotionEvent event, int index) {
        if (!enabled || rulers.isEmpty() || drag != null || ignore(event, index)) return false;
        locate();
        return begin(event, index, event.getX(index) - webLocation[0], event.getY(index) - webLocation[1], false);
    }

    private boolean ignore(MotionEvent event, int index) {
        int tool = event.getToolType(index), buttons = event.getButtonState();
        return tool == MotionEvent.TOOL_TYPE_ERASER
            || (buttons & (MotionEvent.BUTTON_SECONDARY | MotionEvent.BUTTON_TERTIARY
                | MotionEvent.BUTTON_STYLUS_PRIMARY | MotionEvent.BUTTON_STYLUS_SECONDARY)) != 0
            || (palmEnabled && tool != MotionEvent.TOOL_TYPE_STYLUS && tool != MotionEvent.TOOL_TYPE_MOUSE
                && Math.min(event.getTouchMajor(index), event.getTouchMinor(index)) / cssScale >= palmThreshold);
    }

    private boolean begin(MotionEvent event, int pointer, float rawX, float rawY, boolean touch) {
        float cssX = rawX / cssScale, cssY = rawY / cssScale;
        if (!viewport.contains(cssX, cssY)) return false;
        for (RectF rect : covered) if (rect.contains(cssX, cssY)) return false;
        float px = (cssX - originX) / zoom, py = (cssY - originY) / zoom;
        for (int i = rulers.size() - 1; i >= 0; i--) {
            Ruler ruler = rulers.get(i);
            if (ruler.pending != 0) continue;
            float localX = along(ruler, px, py), localY = across(ruler, px, py);
            Action action = hit(ruler, localX, localY);
            if (action == null) continue;
            boolean line = action == Action.TOP || action == Action.BOTTOM;
            float x = 0, y = 0;
            if (line) {
                float edge = action == Action.TOP ? 0 : HEIGHT;
                x = projectX(ruler, localX, edge); y = projectY(ruler, localX, edge);
                if (!ink.accepts(event, pointer, x, y)) return false;
            }
            if (touch) {
                drag = new Drag(ruler, action, event, pointer, px, py);
                drag.startAlong = localX;
                if (line) ink.sample(event, pointer, MotionEvent.ACTION_DOWN, x, y, cos(ruler.angle), sin(ruler.angle));
                requestUnbufferedDispatch(event);
                postInvalidateOnAnimation();
            }
            return true;
        }
        return false;
    }

    private Action hit(Ruler ruler, float x, float y) {
        if (buttonHit(ruler, Action.DELETE, x, y)) return Action.DELETE;
        if (buttonHit(ruler, Action.ROTATE, x, y)) return Action.ROTATE;
        if (buttonHit(ruler, Action.RESIZE, x, y)) return Action.RESIZE;
        float band = Math.max(24, 24 / (zoom * ruler.size));
        if (x < 0 || x > ruler.width || y < -band || y > HEIGHT + band) return null;
        return y <= 0 ? Action.TOP : y >= HEIGHT ? Action.BOTTOM : Action.MOVE;
    }

    private static boolean buttonHit(Ruler ruler, Action action, float x, float y) {
        float half = ruler.layout.isEmpty() ? 24 : 22 * ruler.unit;
        return Math.abs(x - ruler.buttonX(action)) <= half && Math.abs(y - ruler.buttonY(action)) <= half;
    }

    @Override public boolean onTouchEvent(MotionEvent event) {
        int action = event.getActionMasked(), changed = event.getActionIndex();
        if (action == MotionEvent.ACTION_DOWN) {
            if (!enabled || ignore(event, changed)) return false;
            locate();
            return begin(event, changed, event.getX(changed) + location[0] - webLocation[0],
                event.getY(changed) + location[1] - webLocation[1], true);
        }
        Drag active = drag;
        if (active == null) return false;
        if (action == MotionEvent.ACTION_CANCEL) { cancel(); return true; }
        int pointer = event.findPointerIndex(active.contact.pointer);
        if (pointer < 0) return true;
        boolean up = (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_POINTER_UP) && pointer == changed;
        if (!up && action != MotionEvent.ACTION_MOVE) return true;
        float x = ((event.getX(pointer) + location[0] - webLocation[0]) / cssScale - originX) / zoom;
        float y = ((event.getY(pointer) + location[1] - webLocation[1]) / cssScale - originY) / zoom;
        Ruler ruler = active.ruler;
        switch (active.action) {
            case MOVE:
                ruler.x = active.x + x - active.startX; ruler.y = active.y + y - active.startY;
                break;
            case ROTATE:
                rotate(ruler, active.pivotX, active.pivotY, active.angle + bearing(active.pivotX, active.pivotY, x, y) - active.startAngle);
                break;
            case RESIZE:
                float delta = ((x - active.startX) * cos(active.angle) + (y - active.startY) * sin(active.angle)) / ruler.size;
                ruler.width = Math.max(Math.min(active.width, ruler.minimum), Math.min(Math.max(active.width, ruler.maximum), active.width + delta));
                break;
            case TOP:
            case BOTTOM:
                float along = along(ruler, x, y);
                float tick = active.action == Action.TOP ? INCH_TICK : TICK;
                int hundredths = Math.round(10 * Math.abs(along - active.startAlong) / tick);
                if (active.hundredths != hundredths) {
                    active.hundredths = hundredths;
                    active.measurement = (hundredths / 100) + "." + (hundredths % 100 < 10 ? "0" : "")
                        + (hundredths % 100) + (active.action == Action.TOP ? " in" : " cm");
                }
                ink.sample(event, pointer, up ? MotionEvent.ACTION_UP : MotionEvent.ACTION_MOVE,
                    projectX(ruler, along, active.edge()), projectY(ruler, along, active.edge()), cos(ruler.angle), sin(ruler.angle));
                break;
            case DELETE:
                ruler.deleting = up && buttonHit(ruler, Action.DELETE, along(ruler, x, y), across(ruler, x, y));
                break;
        }
        if (up) {
            drag = null;
            if (ruler.deleting || ruler.x != active.x || ruler.y != active.y || ruler.angle != active.angle || ruler.width != active.width) {
                commit(ruler);
            }
        }
        postInvalidateOnAnimation();
        return true;
    }

    private void commit(Ruler ruler) {
        ruler.pending = ++revision;
        events.accept(new JSObject().put("owner", owner).put("scope", scope).put("id", ruler.id)
            .put("version", ruler.version).put("request", ruler.pending).put("delete", ruler.deleting)
            .put("x", ruler.x).put("y", ruler.y).put("angle", ruler.angle).put("width", ruler.width));
    }

    void cancel() {
        if (drag == null) return;
        Drag active = drag; drag = null;
        active.ruler.x = active.x; active.ruler.y = active.y;
        active.ruler.angle = active.angle; active.ruler.width = active.width;
        if (active.line()) ink.cancel(active.contact);
        postInvalidateOnAnimation();
    }

    void cancel(int device) {
        if (drag != null && drag.contact.device == device) cancel();
    }

    @Override protected void onDraw(Canvas canvas) {
        if (rulers.isEmpty()) return;
        locate();
        int saved = canvas.save();
        canvas.translate(webLocation[0] - location[0], webLocation[1] - location[1]);
        canvas.scale(cssScale, cssScale);
        canvas.clipRect(viewport);
        for (RectF rect : covered) canvas.clipOutRect(rect);
        canvas.translate(originX, originY);
        canvas.scale(zoom, zoom);
        for (Ruler ruler : rulers) if (!ruler.deleting) drawRuler(canvas, ruler);
        canvas.restoreToCount(saved);
    }

    private void drawRuler(Canvas canvas, Ruler ruler) {
        int saved = canvas.save();
        canvas.translate(ruler.x, ruler.y); canvas.rotate(ruler.angle); canvas.scale(ruler.size, ruler.size);
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(0x1a5e8199);
        canvas.drawRoundRect(0, 0, ruler.width, HEIGHT, 6, 6, paint);
        paint.setStyle(Paint.Style.STROKE);
        paint.setColor(ruler.color); paint.setStrokeWidth(2);
        canvas.drawRoundRect(0, 0, ruler.width, HEIGHT, 6, 6, paint);
        drawScale(canvas, ruler, true);
        drawScale(canvas, ruler, false);
        if (drag != null && drag.ruler == ruler && drag.line()) {
            paint.setTextAlign(Paint.Align.CENTER);
            canvas.drawText(drag.measurement, ruler.width / 2, HEIGHT / 2, textPaint(13 * ruler.density));
            paint.setTextAlign(Paint.Align.LEFT);
        }
        drawButton(canvas, ruler, Action.DELETE);
        drawButton(canvas, ruler, Action.ROTATE);
        drawButton(canvas, ruler, Action.RESIZE);
        canvas.restoreToCount(saved);
    }

    private void drawScale(Canvas canvas, Ruler ruler, boolean top) {
        float interval = top ? INCH_TICK : TICK;
        float edge = top ? 0 : HEIGHT, direction = top ? 1 : -1;
        paint.setStrokeWidth(1.25f);
        paint.setStyle(Paint.Style.STROKE);
        int count = Math.min(MAX_TICKS, (int)((ruler.width - 2 * ZERO) / interval));
        for (int i = 0; i <= count; i++) {
            float x = ZERO + i * interval;
            float mark = edge + direction * (i % 10 == 0 ? 12 : i % 5 == 0 ? 9 : 6) * ruler.density;
            canvas.drawLine(x, edge, x, mark, paint);
            if (i % 10 == 0) {
                canvas.drawText(SCALE_NUMBERS[i / 10], x - 3, mark + (top ? 10 : -2) * ruler.density, textPaint(8 * ruler.density));
                paint.setStyle(Paint.Style.STROKE);
            }
        }
    }

    private Paint textPaint(float size) {
        paint.setStyle(Paint.Style.FILL);
        paint.setTextSize(size);
        return paint;
    }

    private void drawButton(Canvas canvas, Ruler ruler, Action action) {
        float x = ruler.buttonX(action), y = ruler.buttonY(action);
        float size = ruler.layout.isEmpty() ? 15 : 14 * ruler.unit;
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(drag != null && drag.ruler == ruler && drag.action == action ? 0xffc2e2fb : 0xffeff4f8);
        canvas.drawRoundRect(x - size, y - size, x + size, y + size, size / 3, size / 3, paint);
        paint.setColor(0xff224052); paint.setTextAlign(Paint.Align.CENTER);
        canvas.drawText(action == Action.DELETE ? "×" : action == Action.ROTATE ? "↻" : "↔",
            x, y + size * 0.48f, textPaint(size * 1.45f));
        paint.setTextAlign(Paint.Align.LEFT);
    }

    @Override public void onInitializeAccessibilityNodeInfo(AccessibilityNodeInfo node) {
        super.onInitializeAccessibilityNodeInfo(node);
        node.addAction(new AccessibilityNodeInfo.AccessibilityAction(ROTATE_LEFT, rotateLabel + " −15°"));
        node.addAction(new AccessibilityNodeInfo.AccessibilityAction(ROTATE_RIGHT, rotateLabel + " +15°"));
        node.addAction(new AccessibilityNodeInfo.AccessibilityAction(SHRINK, sizeLabel + " −"));
        node.addAction(new AccessibilityNodeInfo.AccessibilityAction(EXTEND, sizeLabel + " +"));
        node.addAction(new AccessibilityNodeInfo.AccessibilityAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_DISMISS.getId(), deleteLabel));
    }

    @Override public boolean performAccessibilityAction(int action, Bundle arguments) {
        if (!enabled || rulers.isEmpty() || drag != null) return super.performAccessibilityAction(action, arguments);
        Ruler ruler = rulers.get(rulers.size() - 1);
        if (ruler.pending != 0) return false;
        if (action == ROTATE_LEFT || action == ROTATE_RIGHT) {
            float x = ruler.x + ruler.size * (ruler.width / 2 * cos(ruler.angle) - HEIGHT / 2 * sin(ruler.angle));
            float y = ruler.y + ruler.size * (ruler.width / 2 * sin(ruler.angle) + HEIGHT / 2 * cos(ruler.angle));
            rotate(ruler, x, y, ruler.angle + (action == ROTATE_LEFT ? -15 : 15));
        } else if (action == SHRINK || action == EXTEND) {
            ruler.width = Math.max(Math.min(ruler.width, ruler.minimum),
                Math.min(Math.max(ruler.width, ruler.maximum), ruler.width + (action == SHRINK ? -TICK : TICK)));
        } else if (action == AccessibilityNodeInfo.AccessibilityAction.ACTION_DISMISS.getId()) {
            ruler.deleting = true;
        } else return super.performAccessibilityAction(action, arguments);
        commit(ruler); postInvalidateOnAnimation(); return true;
    }

    private float projectX(Ruler ruler, float x, float y) {
        return webLocation[0] + (originX + zoom * (ruler.x + ruler.size * (x * cos(ruler.angle) - y * sin(ruler.angle)))) * cssScale;
    }

    private float projectY(Ruler ruler, float x, float y) {
        return webLocation[1] + (originY + zoom * (ruler.y + ruler.size * (x * sin(ruler.angle) + y * cos(ruler.angle)))) * cssScale;
    }

    private static float along(Ruler ruler, float x, float y) {
        return ((x - ruler.x) * cos(ruler.angle) + (y - ruler.y) * sin(ruler.angle)) / ruler.size;
    }

    private static float across(Ruler ruler, float x, float y) {
        return ((y - ruler.y) * cos(ruler.angle) - (x - ruler.x) * sin(ruler.angle)) / ruler.size;
    }

    private static void rotate(Ruler ruler, float x, float y, float angle) {
        ruler.angle = ((angle % 360 + 540) % 360) - 180;
        ruler.x = x - ruler.size * (ruler.width / 2 * cos(ruler.angle) - HEIGHT / 2 * sin(ruler.angle));
        ruler.y = y - ruler.size * (ruler.width / 2 * sin(ruler.angle) + HEIGHT / 2 * cos(ruler.angle));
    }

    private static float bearing(float x, float y, float px, float py) { return (float)Math.toDegrees(Math.atan2(py - y, px - x)); }
    private static float cos(float degrees) { return (float)Math.cos(Math.toRadians(degrees)); }
    private static float sin(float degrees) { return (float)Math.sin(Math.toRadians(degrees)); }
    private static float coordinate(JSONObject value, String name) throws JSONException {
        float number = (float)value.getDouble(name);
        if (!Float.isFinite(number)) throw new IllegalArgumentException("Invalid ruler coordinate");
        return number;
    }
}
