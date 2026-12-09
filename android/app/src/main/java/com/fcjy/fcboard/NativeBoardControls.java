package com.fcjy.fcboard;

import android.animation.Keyframe;
import android.animation.PropertyValuesHolder;
import android.animation.ValueAnimator;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.graphics.drawable.StateListDrawable;
import android.view.animation.LinearInterpolator;
import android.graphics.Color;
import android.graphics.Region;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.PictureDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import com.caverock.androidsvg.SVG;
import com.caverock.androidsvg.SVGParseException;
import com.getcapacitor.JSObject;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Native views occupy the same toolbar slots as the board's shared layout. */
final class NativeBoardControls {
    private final MainActivity activity;
    private final FrameLayout host;
    private final View web;
    private final Consumer<JSObject> actions;
    private final Map<String, Control> controls = new HashMap<>();
    private final List<View> surfaces = new ArrayList<>();
    private final int[] origin = new int[2];
    private final int[] webOrigin = new int[2];
    private final Region hit = new Region();
    private String owner = "";
    private HorizontalScrollView scroller;
    private FrameLayout track;
    private float scale;

    private static final class Control {
        FrameLayout button;
        ImageView icon;
        Label label;
        String svg;
        String appearance;
    }

    NativeBoardControls(MainActivity activity, FrameLayout host, View web, Consumer<JSObject> actions) {
        this.activity = activity;
        this.host = host;
        this.web = web;
        this.actions = actions;
    }

    void show(JSObject next) throws JSONException {
        String nextOwner = next.getString("owner");
        JSONArray buttons = next.getJSONArray("buttons");
        if (!owner.equals(nextOwner)) {
            if (buttons.length() == 0) return;
            clear();
            owner = nextOwner;
        }
        scale = web.getWidth() / (float)next.getDouble("viewport");
        if (!Float.isFinite(scale) || scale <= 0) {
            throw new IllegalStateException("Native toolbar viewport is not ready");
        }
        host.getLocationInWindow(origin);
        web.getLocationInWindow(webOrigin);
        hit.setEmpty();
        updateSurfaces(next.getJSONArray("surfaces"));
        JSONObject scroll = next.optJSONObject("track");
        if (scroll != null) updateTrack(scroll);
        Set<String> visible = new HashSet<>();
        for (int i = 0; i < buttons.length(); i++) {
            JSONObject item = buttons.getJSONObject(i);
            String id = item.getString("id");
            String scope = item.getString("scope");
            FrameLayout parent = "drawing".equals(scope) ? track : host;
            FrameLayout.LayoutParams position = position(item.getJSONArray("bounds"), parent == host);
            if (position.width <= 0 || position.height <= 0 || parent == null) continue;
            Control control = controls.computeIfAbsent(id, this::createControl);
            place(parent, control.button, position);
            if (parent == host) addHit(position);
            String label = item.getString("label");
            String content = item.getString("text");
            control.button.setContentDescription(label.isEmpty() ? content : label);
            boolean enabled = item.getBoolean("enabled");
            control.button.setEnabled(enabled);
            int color = Color.parseColor(item.getString("color"));
            int fill = Color.parseColor(item.getString("background"));
            int radius = pixels(item.getDouble("radius"));
            String appearance = fill + ":" + radius;
            if (!appearance.equals(control.appearance)) {
                control.appearance = appearance;
                StateListDrawable states = new StateListDrawable();
                if (Color.alpha(fill) == 0) states.addState(new int[]{android.R.attr.state_pressed, android.R.attr.state_enabled},
                    background(0xffebebeb, radius));
                states.addState(new int[0], background(fill, radius));
                control.button.setBackground(states);
            }
            JSONArray textBounds = item.optJSONArray("textBounds");
            if (textBounds != null && !content.isEmpty()) {
                place(control.button, control.label, position(textBounds, false));
                control.label.update(content, color, (float)item.getDouble("fontSize") * scale,
                    item.getInt("fontWeight"), item.getBoolean("rtl"),
                    (float)item.getDouble("labelShift") * scale, item.getDouble("labelDuration"));
            } else detach(control.label);
            String svg = item.optString("icon");
            if (!svg.equals(control.svg)) {
                control.svg = svg;
                updateIcon(control);
            }
            JSONArray iconBounds = item.optJSONArray("iconBounds");
            if (iconBounds != null) place(control.button, control.icon, position(iconBounds, false));
            else detach(control.icon);
            visible.add(id);
        }
        controls.entrySet().removeIf(entry -> {
            if (visible.contains(entry.getKey())) return false;
            detach(entry.getValue().button);
            return true;
        });
        if (scroll == null) removeTrack();
    }

    private FrameLayout.LayoutParams position(JSONArray bounds, boolean inHost) throws JSONException {
        int left = pixels(bounds.getDouble(0)), top = pixels(bounds.getDouble(1));
        FrameLayout.LayoutParams result = new FrameLayout.LayoutParams(
            pixels(bounds.getDouble(2)) - left, pixels(bounds.getDouble(3)) - top, Gravity.TOP | Gravity.LEFT);
        result.leftMargin = left + (inHost ? webOrigin[0] - origin[0] : 0);
        result.topMargin = top + (inHost ? webOrigin[1] - origin[1] : 0);
        return result;
    }

    private static void detach(View view) {
        if (view.getParent() instanceof ViewGroup) ((ViewGroup)view.getParent()).removeView(view);
    }

    private static void place(FrameLayout parent, View view, FrameLayout.LayoutParams position) {
        if (view.getParent() != parent) {
            detach(view);
            parent.addView(view, position);
        } else {
            FrameLayout.LayoutParams current = (FrameLayout.LayoutParams)view.getLayoutParams();
            if (current.width != position.width || current.height != position.height ||
                current.leftMargin != position.leftMargin || current.topMargin != position.topMargin) {
                view.setLayoutParams(position);
            }
        }
    }

    private GradientDrawable background(int color, float radius) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(radius);
        return drawable;
    }

    private void updateSurfaces(JSONArray next) throws JSONException {
        for (int i = 0; i < next.length(); i++) {
            JSONObject item = next.getJSONObject(i);
            FrameLayout.LayoutParams bounds = position(item.getJSONArray("bounds"), true);
            if (i == surfaces.size()) {
                View surface = new View(activity);
                surface.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
                surfaces.add(surface);
                host.addView(surface, i, bounds);
            }
            View surface = surfaces.get(i);
            int color = item.getBoolean("navigation") ? 0xfff2f2f2 : 0xfffcfcfe;
            int radius = pixels(item.getDouble("radius"));
            String appearance = color + ":" + radius;
            if (!appearance.equals(surface.getTag())) {
                surface.setBackground(background(color, radius));
                surface.setTag(appearance);
            }
            place(host, surface, bounds);
        }
        while (surfaces.size() > next.length()) host.removeView(surfaces.remove(surfaces.size() - 1));
    }

    private void updateTrack(JSONObject scroll) throws JSONException {
        FrameLayout.LayoutParams bounds = position(scroll.getJSONArray("bounds"), true);
        addHit(bounds);
        int width = pixels(scroll.getDouble("width"));
        if (scroller == null) {
            scroller = new HorizontalScrollView(activity);
            scroller.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
            scroller.setHorizontalScrollBarEnabled(false);
            track = new FrameLayout(activity);
            scroller.addView(track, new FrameLayout.LayoutParams(width, bounds.height));
            int initial = pixels(scroll.optDouble("initial", 0));
            scroller.addOnLayoutChangeListener(new View.OnLayoutChangeListener() {
                @Override public void onLayoutChange(View view, int left, int top, int right, int bottom,
                        int oldLeft, int oldTop, int oldRight, int oldBottom) {
                    view.removeOnLayoutChangeListener(this);
                    view.scrollTo(initial, 0);
                }
            });
        }
        if (track.getMinimumWidth() != width) track.setMinimumWidth(width);
        if (track.getLayoutParams().width != width || track.getLayoutParams().height != bounds.height) {
            track.setLayoutParams(new FrameLayout.LayoutParams(width, bounds.height));
        }
        place(host, scroller, bounds);
    }

    private void removeTrack() {
        if (scroller != null) host.removeView(scroller);
        scroller = null;
        track = null;
    }

    private Control createControl(String id) {
        Control control = new Control();
        control.button = new FrameLayout(activity);
        control.button.setClipChildren(false);
        control.button.setFocusable(true);
        control.button.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_YES);
        control.icon = new ImageView(activity);
        control.icon.setScaleType(ImageView.ScaleType.FIT_XY);
        control.label = new Label(activity);
        control.label.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        control.button.setOnClickListener(view -> actions.accept(action(id)));
        return control;
    }

    private static final class Label extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
        private String text = "";
        private float shift, offset;
        private int weight;
        private boolean rtl;
        private double duration;
        private ValueAnimator animation;

        Label(MainActivity context) { super(context); }

        void update(String next, int color, float size, int fontWeight, boolean rightToLeft, float distance, double seconds) {
            paint.setColor(color);
            paint.setTextSize(size);
            if (weight != fontWeight) {
                weight = fontWeight;
                paint.setTypeface(Typeface.create("sans-serif", weight >= 600 ? Typeface.BOLD : Typeface.NORMAL));
            }
            if (!text.equals(next) || shift != distance || duration != seconds || rtl != rightToLeft) {
                text = next;
                rtl = rightToLeft;
                shift = distance;
                duration = seconds;
                restart();
            }
            invalidate();
        }

        private void restart() {
            if (animation != null) animation.cancel();
            animation = null;
            offset = 0;
            if (!isAttachedToWindow() || shift == 0 || duration <= 0) return;
            animation = ValueAnimator.ofPropertyValuesHolder(PropertyValuesHolder.ofKeyframe("offset",
                Keyframe.ofFloat(0, 0), Keyframe.ofFloat(.16f, 0),
                Keyframe.ofFloat(.84f, shift), Keyframe.ofFloat(1, shift)));
            animation.setInterpolator(new LinearInterpolator());
            animation.setDuration(Math.round(duration * 1000));
            animation.setRepeatCount(ValueAnimator.INFINITE);
            animation.setRepeatMode(ValueAnimator.REVERSE);
            animation.addUpdateListener(frame -> {
                offset = (float)frame.getAnimatedValue();
                invalidate();
            });
            animation.start();
        }

        @Override protected void onAttachedToWindow() {
            super.onAttachedToWindow();
            restart();
        }

        @Override protected void onDetachedFromWindow() {
            if (animation != null) animation.cancel();
            animation = null;
            super.onDetachedFromWindow();
        }

        @Override protected void onDraw(Canvas canvas) {
            canvas.save();
            canvas.clipRect(0, 0, getWidth(), getHeight());
            float width = paint.measureText(text);
            float left = width <= getWidth() ? (getWidth() - width) / 2 : rtl ? getWidth() - width : 0;
            float baseline = (getHeight() - paint.ascent() - paint.descent()) / 2;
            canvas.drawText(text, left + offset, baseline, paint);
            canvas.restore();
        }
    }

    private void updateIcon(Control control) {
        try {
            control.icon.setImageDrawable(control.svg.isEmpty() ? null :
                new PictureDrawable(SVG.getFromString(control.svg).renderToPicture()));
        } catch (SVGParseException unavailable) {
            control.icon.setImageDrawable(null);
        }
    }

    private JSObject action(String id) {
        JSObject event = new JSObject().put("owner", owner).put("id", id);
        Control control = controls.get(id);
        if (scroller != null && control != null && control.button.getParent() == track) {
            event.put("scroll", scroller.getScrollX() / scale);
        }
        return event;
    }

    boolean contains(float x, float y) {
        if (hit.isEmpty()) return false;
        host.getLocationInWindow(origin);
        return hit.contains((int)Math.floor(x - origin[0]), (int)Math.floor(y - origin[1]));
    }

    private void addHit(FrameLayout.LayoutParams bounds) {
        hit.op(bounds.leftMargin, bounds.topMargin,
            bounds.leftMargin + bounds.width, bounds.topMargin + bounds.height, Region.Op.UNION);
    }

    void clear() {
        for (Control control : controls.values()) detach(control.button);
        controls.clear();
        for (View surface : surfaces) host.removeView(surface);
        surfaces.clear();
        removeTrack();
        hit.setEmpty();
        owner = "";
    }

    private int pixels(double css) { return (int)Math.round(css * scale); }
}
