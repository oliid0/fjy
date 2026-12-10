package com.fcjy.fcboard;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Picture;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import com.caverock.androidsvg.SVG;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** The Android toolbar owns its geometry, drawing and touch targets. Dimensions
 * are the design units of BottomBar.scss, verified against the old Web toolbar. */
final class NativeBoardToolbar extends FrameLayout {
    interface Action {
        void run(String id, float scroll);
    }

    private static final int SURFACE = 0xfffcfcfe;
    private static final int FOREGROUND = 0xff010101;
    private static final int DISABLED = 0xff979797;
    private static final int SELECTED = 0xff0368ff;
    private static final float BUTTON = 58, PADDING = 8, HEIGHT = 74;
    private final JSONObject definitions;
    private final JSONObject icons;
    private final JSONObject launchLabels;
    private final JSONArray defaultTools;
    private final Action action;
    private final android.content.SharedPreferences preferences;
    private final Map<String, Picture> pictures = new HashMap<>();
    private final List<View> touchSurfaces = new ArrayList<>();
    private final int[] location = new int[2];
    private final Map<String, Control> buttons = new HashMap<>();
    private JSONObject state;
    private String layout = "";
    private String signature = "";
    private HorizontalScrollView track;
    private float viewport, scale = 1, unit = 1;
    private int leftInset, rightInset, bottomInset;

    NativeBoardToolbar(Context context, Action action) {
        super(context);
        this.action = action;
        setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
        setClipChildren(false);
        try (InputStream input = context.getAssets().open("board-toolbar/definition.json");
             ByteArrayOutputStream contents = new ByteArrayOutputStream()) {
            byte[] bytes = new byte[4096];
            for (int count; (count = input.read(bytes)) != -1;) contents.write(bytes, 0, count);
            JSONObject model = new JSONObject(contents.toString("UTF-8"));
            definitions = model.getJSONObject("buttons");
            icons = model.getJSONObject("icons");
            defaultTools = model.getJSONArray("defaults");
            boolean chinese = "zh".equals(context.getResources().getConfiguration().getLocales().get(0).getLanguage());
            launchLabels = model.getJSONObject("languages").getJSONObject(chinese ? "zh-CN" : "en");
        } catch (IOException | JSONException error) {
            throw new IllegalStateException("Missing native whiteboard toolbar resources", error);
        }
        preferences = context.getSharedPreferences("native-board-startup", Context.MODE_PRIVATE);
        state = restore();

        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(this, (view, insets) -> {
            androidx.core.graphics.Insets safe = insets.getInsets(
                androidx.core.view.WindowInsetsCompat.Type.displayCutout()
                | androidx.core.view.WindowInsetsCompat.Type.systemBars());
            if (leftInset != safe.left || rightInset != safe.right || bottomInset != safe.bottom) {
                leftInset = safe.left;
                rightInset = safe.right;
                bottomInset = safe.bottom;
                post(this::reflow);
            }
            return insets;
        });
    }

    void synchronize(JSONObject next) {
        String serialized = next.toString();
        if (signature.equals(serialized)) return;
        signature = serialized;
        state = next;
        viewport = (float)next.optDouble("viewport", 0);
        String arrangement = viewport + ":" + next.optBoolean("visible", true) + ":" + next.optBoolean("collapsed")
            + ":" + next.optBoolean("collapseEnabled") + ":" + next.optBoolean("reversed")
            + ":" + next.optBoolean("viewMode") + ":" + next.optString("items");
        if (!arrangement.equals(layout)) {
            layout = arrangement;
            reflow();
        } else for (Control button : buttons.values()) button.update();
        saveForLaunch(next);
    }

    private JSONObject restore() {
        try {
            return new JSONObject(preferences.getString("toolbar", "{}"));
        } catch (JSONException invalid) {
            return new JSONObject();
        }
    }

    private void saveForLaunch(JSONObject current) {
        try {
            JSONObject next = new JSONObject(current.toString());
            next.remove("viewport");
            next.put("visible", true);
            next.put("viewMode", false);
            JSONObject controls = next.getJSONObject("controls");
            for (java.util.Iterator<String> iterator = controls.keys(); iterator.hasNext();) {
                String id = iterator.next();
                JSONObject button = controls.getJSONObject(id);
                button.put("selected", "pen".equals(id));
                button.put("enabled", !"undo".equals(id) && !"redo".equals(id) && !"previous".equals(id) && !"next".equals(id));
                if ("boards".equals(id)) button.put("text", "1 / 1");
            }
            String value = next.toString();
            if (!value.equals(preferences.getString("toolbar", null))) {
                preferences.edit().putString("toolbar", value).apply();
            }
        } catch (JSONException invalid) {
            android.util.Log.w("FcboardToolbar", "Unable to store toolbar settings", invalid);
        }
    }

    @Override protected void onSizeChanged(int w, int h, int oldWidth, int oldHeight) {
        super.onSizeChanged(w, h, oldWidth, oldHeight);
        post(this::reflow);
    }

    boolean contains(float x, float y) {
        if (!isShown()) return false;
        for (View surface : touchSurfaces) {
            surface.getLocationInWindow(location);
            if (x >= location[0] && y >= location[1]
                    && x < location[0] + surface.getWidth() && y < location[1] + surface.getHeight()) return true;
        }
        return false;
    }

    private void reflow() {
        if (getWidth() == 0 || getHeight() == 0) return;
        int scroll = track == null ? 0 : track.getScrollX();
        track = null;
        touchSurfaces.clear();
        buttons.clear();
        removeAllViews();
        if (!state.optBoolean("visible", true)) return;
        scale = viewport > 0 ? getWidth() / viewport : getResources().getDisplayMetrics().density;
        float cssWidth = getWidth() / scale;
        unit = scale * (cssWidth <= 360 ? .54f : .67f);
        float left = Math.max(20 * unit, leftInset), right = getWidth() - Math.max(20 * unit, rightInset);
        float bottom = getHeight() - bottomInset;
        boolean hidden = state.optBoolean("collapsed");
        boolean reversed = state.optBoolean("reversed");
        boolean showHandle = hidden || state.optBoolean("collapseEnabled");
        if (showHandle) {
            float y = bottom - (hidden ? 20 : HEIGHT + 20) * unit;
            Control handle = control("collapse", 40, 20);
            place(this, handle, (left + right - 40 * unit) / 2, y, 40 * unit, 20 * unit);
            touchSurfaces.add(handle);
        }
        if (hidden) return;
        float top = bottom - HEIGHT * unit;
        float leading = 418 * unit, trailing = 80 * unit;
        FrameLayout nav = surface(reversed ? right - leading : left, top, leading);
        fillNavigation(nav, reversed);
        FrameLayout swap = surface(reversed ? left : right - trailing, top, trailing);
        add(swap, "swap", 14, PADDING, BUTTON, BUTTON);

        List<String> drawing = new ArrayList<>();
        if (state.optBoolean("viewMode")) {
            Control edit = control("edit", BUTTON, BUTTON);
            place(this, edit, (left + right - BUTTON * unit) / 2,
                bottom - BUTTON * unit, BUTTON * unit, BUTTON * unit);
            touchSurfaces.add(edit);
            return;
        }
        drawing.add("pen");
        drawing.add("eraser");
        drawing.add("select");
        JSONArray order = state.optJSONArray("items");
        if (order == null) order = defaultTools;
        for (int i = 0; i < order.length(); i++) {
            String id = order.optString(i);
            if (definitions.has(id)) drawing.add("split".equals(id) ? "splitTool" : id);
        }
        float content = (2 * PADDING + drawing.size() * BUTTON) * unit;
        float centerLeft = left;
        float area = right - left;
        if (cssWidth <= 1000) {
            centerLeft += (reversed ? trailing : leading) + 6 * unit;
            area -= leading + trailing + 12 * unit;
        }
        float width = Math.max(0, Math.min(content, area));
        if (width <= 0) return;
        track = new HorizontalScrollView(getContext());
        track.setHorizontalScrollBarEnabled(false);
        track.setOverScrollMode(View.OVER_SCROLL_NEVER);
        track.setFillViewport(false);
        track.setBackground(background(SURFACE));
        FrameLayout buttons = new FrameLayout(getContext());
        buttons.setMinimumWidth(Math.round(content));
        track.addView(buttons, new FrameLayout.LayoutParams(Math.round(content), Math.round(HEIGHT * unit)));
        for (int i = 0; i < drawing.size(); i++) add(buttons, drawing.get(i), PADDING + i * BUTTON, PADDING, BUTTON, BUTTON);
        place(this, track, centerLeft + (area - width) / 2, top, width, HEIGHT * unit);
        touchSurfaces.add(track);
        HorizontalScrollView visibleTrack = track;
        if (scroll != 0) visibleTrack.post(() -> visibleTrack.scrollTo(scroll, 0));
    }

    private void fillNavigation(FrameLayout bar, boolean reversed) {
        add(bar, "menu", reversed ? 352 : 8, PADDING, BUTTON, BUTTON);
        float navLeft = reversed ? 136 : 72;
        FrameLayout navigation = new FrameLayout(getContext());
        navigation.setBackground(background(0xfff2f2f2));
        place(bar, navigation, navLeft * unit, PADDING * unit, 210 * unit, BUTTON * unit);
        float pageLeft = reversed ? 48 : 0;
        add(navigation, "previous", pageLeft, 15, 28, 28);
        add(navigation, "boards", pageLeft + 28, 15, 106, 28);
        add(navigation, "next", pageLeft + 134, 15, 28, 28);
        add(navigation, "new", reversed ? 8 : 174, 15, 28, 28);
        add(bar, "split", reversed ? 72 : 288, PADDING, BUTTON, BUTTON);
        add(bar, "collab", reversed ? 8 : 352, PADDING, BUTTON, BUTTON);
    }

    private FrameLayout surface(float x, float y, float width) {
        FrameLayout panel = new FrameLayout(getContext());
        panel.setBackground(background(SURFACE));
        place(this, panel, x, y, width, HEIGHT * unit);
        touchSurfaces.add(panel);
        return panel;
    }

    private GradientDrawable background(int color) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(12 * unit);
        return shape;
    }

    private static void place(FrameLayout parent, View child, float x, float y, float w, float h) {
        int left = Math.round(x), top = Math.round(y);
        LayoutParams bounds = new LayoutParams(Math.round(x + w) - left, Math.round(y + h) - top, Gravity.TOP | Gravity.LEFT);
        bounds.leftMargin = left;
        bounds.topMargin = top;
        parent.addView(child, bounds);
    }

    private void add(FrameLayout parent, String id, float x, float y, float width, float height) {
        place(parent, control(id, width, height), x * unit, y * unit, width * unit, height * unit);
    }

    private Control control(String id, float width, float height) {
        Control button = new Control(id, width);
        buttons.put(id, button);
        button.update();
        return button;
    }

    private Picture icon(String name, int color, String paint, JSONArray gradient) {
        String key = name + ":" + color + ":" + paint + ":" + gradient;
        Picture cached = pictures.get(key);
        if (cached != null) return cached;
        JSONArray icon = icons.optJSONArray(name);
        if (icon == null) return null;
        String tint = String.format(java.util.Locale.ROOT, "#%06x", color & 0xffffff);
        String body = icon.optString(1).replace("currentColor", tint);
        if (!paint.isEmpty() && paint.matches("#[0-9a-fA-F]{3,8}")) {
            body = body.replaceFirst("fill=\"[^\"]*\"", "fill=\"" + paint + "\"");
        }
        if (gradient != null && gradient.length() > 1 && gradient.length() <= 16) {
            StringBuilder stops = new StringBuilder();
            for (int i = 0; i < gradient.length(); i++) {
                String stop = gradient.optString(i);
                if (!stop.matches("#[0-9a-fA-F]{3,8}")) break;
                stops.append("<stop offset=\"").append(i / (float)(gradient.length() - 1))
                    .append("\" stop-color=\"").append(stop).append("\"/>");
            }
            body = "<defs><linearGradient id=\"ink\" x1=\"0%\" y1=\"0%\" x2=\"0%\" y2=\"100%\">"
                + stops + "</linearGradient></defs>" + body.replaceFirst("fill=\"[^\"]*\"", "fill=\"url(#ink)\"");
        }
        try {
            SVG image = SVG.getFromString("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\""
                + icon.optString(0) + "\" fill=\"" + tint + "\">" + body + "</svg>");
            boolean handle = "show".equals(name) || "hide".equals(name);
            Picture picture = image.renderToPicture(handle ? 128 : 64, 64);
            if (pictures.size() >= 128) pictures.clear();
            pictures.put(key, picture);
            return picture;
        } catch (com.caverock.androidsvg.SVGParseException error) {
            android.util.Log.e("FcboardToolbar", "Invalid vector " + name, error);
            return null;
        }
    }

    private final class Control extends View {
        private final Paint brush = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
        private final RectF box = new RectF();
        private final String id;
        private final float designWidth;
        private String iconName, text, appearance;
        private boolean selected, rtl;
        private long labelStart;

        Control(String id, float designWidth) {
            super(NativeBoardToolbar.this.getContext());
            this.id = id;
            this.designWidth = designWidth;
            setFocusable(true);
            setOnClickListener(view -> action.run(id, track == null ? 0 : track.getScrollX() / scale));
            brush.setTypeface(Typeface.create("sans-serif", Typeface.NORMAL));
        }

        void update() {
            JSONArray entry = definitions.optJSONArray(id);
            JSONObject controls = state.optJSONObject("controls");
            JSONObject model = controls == null ? null : controls.optJSONObject(id);
            boolean known = model != null;
            if (model == null) model = new JSONObject();
            String icon = entry == null ? "" : entry.optString(0);
            String key = entry == null ? "" : entry.optString(1);
            String label = model.optString("label", launchLabels.optString(key));
            String title = model.optString("text", launchLabels.optString(entry == null ? "" : entry.optString(2, key)));
            boolean active = model.optBoolean("selected", !known && id.equals("pen"));
            boolean enabled = model.optBoolean("enabled", known || !id.equals("undo") && !id.equals("redo")
                && !id.equals("previous") && !id.equals("next"));
            boolean direction = model.optBoolean("rtl");
            if ("collapse".equals(id)) icon = state.optBoolean("collapsed") ? "show" : "hide";
            if ("multi".equals(id) && !state.optBoolean("multi", true)) icon = "single";
            if ("boards".equals(id) && !known) title = "1 / 1";
            if (!known && ("collapse".equals(id) || "edit".equals(id) || designWidth == 28)) title = "";
            String penStyle = "pen".equals(id) ? state.optString("fine") + state.optString("thick")
                + state.optString("fineGradient") + state.optString("thickGradient") + state.optBoolean("dual") : "";
            String next = icon + title + label + active + enabled + direction + penStyle;
            if (next.equals(appearance)) return;
            appearance = next;
            setContentDescription(label);
            setEnabled(enabled);
            setSelected(active);
            iconName = icon;
            if (!title.equals(text) || rtl != direction) labelStart = SystemClock.uptimeMillis();
            text = title;
            selected = active;
            rtl = direction;
            invalidate();
        }

        @Override protected void drawableStateChanged() {
            super.drawableStateChanged();
            invalidate();
        }

        @Override public CharSequence getAccessibilityClassName() {
            return "android.widget.Button";
        }

        @Override protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            float w = getWidth(), h = getHeight();
            if (selected || isPressed() && isEnabled() && !id.equals("undo") && !id.equals("redo")) {
                brush.setColor(selected ? SELECTED : 0xffebebeb);
                canvas.drawRoundRect(0, 0, w, h, 12 * unit, 12 * unit, brush);
            }
            if (hasFocus() && !isInTouchMode()) {
                brush.setColor(SELECTED);
                brush.setStyle(Paint.Style.STROKE);
                brush.setStrokeWidth(2 * unit);
                canvas.drawRoundRect(unit, unit, w - unit, h - unit, 12 * unit, 12 * unit, brush);
                brush.setStyle(Paint.Style.FILL);
            }
            int color = !isEnabled() ? DISABLED : selected ? SURFACE : FOREGROUND;
            boolean pen = id.equals("pen");
            boolean handle = id.equals("collapse");
            float iconSize = (pen ? 30 : 28) * unit;
            float top = (h - iconSize - (text.isEmpty() ? 0 : 20 * unit)) / 2;
            float x = (w - iconSize) / 2;
            if (handle) {
                drawIcon(canvas, iconName, color, "", 0, 0, w, h);
            } else if (pen) {
                drawIcon(canvas, "penBodyItalic", color, "", x + 5*unit, top + 5*unit, 20*unit, 20*unit);
                drawIcon(canvas, "penThinHead", color, state.optString("fine", "#010101"), x, top + 23*unit, 5*unit, 5*unit);
                if (state.optBoolean("dual")) {
                    drawIcon(canvas, "penThickHead", color, state.optString("thick", "#26c255"), x + 22*unit, top + 2*unit, 6*unit, 6*unit);
                }
            } else {
                drawIcon(canvas, iconName, color, "", x, top, iconSize, iconSize);
            }
            if (!text.isEmpty()) {
                brush.setColor(color);
                brush.setTextSize((id.equals("boards") ? 20 : 10) * unit);
                float textWidth = brush.measureText(text);
                float overflow = Math.max(0, textWidth - w);
                float textX = Math.max(0, (w - textWidth) / 2);
                if (overflow > 0 && ValueAnimator.areAnimatorsEnabled()) {
                    float cycle = (2 + overflow / scale / 22) * 1000;
                    float progress = ((SystemClock.uptimeMillis() - labelStart) % (long)(cycle * 2)) / cycle;
                    if (progress > 1) progress = 2 - progress;
                    float shift = Math.min(1, Math.max(0, (progress - .16f) / .68f)) * overflow;
                    textX = rtl ? shift - overflow : -shift;
                    postInvalidateOnAnimation();
                }
                float center = id.equals("boards") ? h / 2 : top + iconSize + 11 * unit;
                canvas.save();
                canvas.clipRect(0, 0, w, h);
                canvas.drawText(text, textX, center - (brush.ascent() + brush.descent()) / 2, brush);
                canvas.restore();
            }
        }

        private void drawIcon(Canvas canvas, String name, int color, String paint, float x, float y, float w, float h) {
            JSONArray gradient = "penThinHead".equals(name) ? state.optJSONArray("fineGradient")
                : "penThickHead".equals(name) ? state.optJSONArray("thickGradient") : null;
            Picture shape = icon(name, color, paint, gradient);
            if (shape == null) return;
            box.set(x, y, x + w, y + h);
            canvas.drawPicture(shape, box);
        }
    }
}
