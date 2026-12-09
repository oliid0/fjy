package com.fcjy.fcboard;

import android.graphics.Color;
import android.graphics.Region;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.PictureDrawable;
import android.graphics.drawable.RippleDrawable;
import android.content.res.ColorStateList;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.ScrollView;
import android.widget.TextView;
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
    private final int surfaceColor = Color.rgb(252, 252, 254);
    private String owner = "";
    private VisualDialog panel;
    private String panelId;
    private JSONObject layout;
    private HorizontalScrollView scroller;
    private FrameLayout track;
    private ScrollView toolboxScroll;
    private FrameLayout toolboxContent;
    private float scale;

    private static final class Control {
        LinearLayout button;
        ImageView icon;
        TextView label;
        String svg;
        boolean painted;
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
        layout = next;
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
        JSONObject toolbox = next.optJSONObject("toolbox");
        if (toolbox != null) updateToolbox(toolbox);
        Set<String> visible = new HashSet<>();
        for (int i = 0; i < buttons.length(); i++) {
            JSONObject item = buttons.getJSONObject(i);
            String id = item.getString("id");
            String scope = item.getString("scope");
            FrameLayout parent = "toolbox".equals(scope) ? toolboxContent : "drawing".equals(scope) ? track : host;
            FrameLayout.LayoutParams position = position(item.getJSONArray("bounds"), parent == host);
            if (position.width <= 0 || position.height <= 0 || parent == null) continue;
            Control control = controls.computeIfAbsent(id, key -> createControl(key, item.optString("panel")));
            place(parent, control.button, position);
            if (parent == host) addHit(position);
            String label = item.getString("label");
            String content = item.getString("text");
            if (!content.contentEquals(control.label.getText())) control.label.setText(content);
            String description = label.isEmpty() || label.equals(content) || content.isEmpty()
                ? (label.isEmpty() ? content : label) : label + " " + content;
            if (!description.contentEquals(control.button.getContentDescription() == null ? "" : control.button.getContentDescription())) {
                control.button.setContentDescription(description);
            }
            control.label.setVisibility(content.isEmpty() ? View.GONE : View.VISIBLE);
            float fontSize = (float)item.getDouble("fontSize") * scale;
            if (control.label.getTextSize() != fontSize) control.label.setTextSize(TypedValue.COMPLEX_UNIT_PX, fontSize);
            boolean selected = item.getBoolean("selected");
            boolean enabled = item.getBoolean("enabled");
            if (!control.painted || control.button.isSelected() != selected || control.button.isEnabled() != enabled) {
                setAppearance(control, selected, enabled);
            }
            String svg = item.optString("icon");
            if (!svg.equals(control.svg)) {
                control.svg = svg;
                updateIcon(control);
            }
            int iconWidth = pixels(item.getDouble("iconWidth")), iconHeight = pixels(item.getDouble("iconHeight"));
            control.icon.setVisibility(iconWidth > 0 && iconHeight > 0 ? View.VISIBLE : View.GONE);
            LinearLayout.LayoutParams iconSize = (LinearLayout.LayoutParams)control.icon.getLayoutParams();
            if (iconSize.width != iconWidth || iconSize.height != iconHeight) {
                control.icon.setLayoutParams(new LinearLayout.LayoutParams(iconWidth, iconHeight));
            }
            visible.add(id);
        }
        controls.entrySet().removeIf(entry -> {
            if (visible.contains(entry.getKey())) return false;
            detach(entry.getValue().button);
            return true;
        });
        if (scroll == null) removeTrack();
        if (toolbox == null) removeToolbox();
        if (panelId != null && !visible.contains(panelId)) dismissPanel();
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

    private GradientDrawable background(int color) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(dp(8));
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
            int color = item.getBoolean("navigation") ? Color.rgb(242, 242, 242) : surfaceColor;
            if (!(surface.getTag() instanceof Integer) || (Integer)surface.getTag() != color) {
                surface.setBackground(background(color));
                surface.setTag(color);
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

    private void updateToolbox(JSONObject toolbox) throws JSONException {
        FrameLayout.LayoutParams bounds = position(toolbox.getJSONArray("bounds"), true);
        addHit(bounds);
        int height = pixels(toolbox.getDouble("height"));
        if (toolboxScroll == null) {
            toolboxScroll = new ScrollView(activity);
            toolboxScroll.setFillViewport(true);
            toolboxScroll.setBackground(background(surfaceColor));
            toolboxScroll.setClipToOutline(true);
            toolboxScroll.setVerticalScrollBarEnabled(false);
            toolboxContent = new FrameLayout(activity);
            toolboxScroll.addView(toolboxContent, new FrameLayout.LayoutParams(-1, height));
        }
        if (toolboxContent.getMinimumHeight() != height) toolboxContent.setMinimumHeight(height);
        place(host, toolboxScroll, bounds);
    }

    private void removeToolbox() {
        if (toolboxScroll != null) host.removeView(toolboxScroll);
        toolboxScroll = null;
        toolboxContent = null;
    }

    private Control createControl(String id, String tool) {
        Control control = new Control();
        control.button = new LinearLayout(activity);
        control.button.setOrientation(LinearLayout.VERTICAL);
        control.button.setGravity(Gravity.CENTER);
        control.button.setFocusable(true);
        control.button.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_YES);
        control.icon = new ImageView(activity);
        control.label = new TextView(activity);
        control.label.setSingleLine(true);
        control.label.setIncludeFontPadding(false);
        control.label.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        control.button.addView(control.icon, new LinearLayout.LayoutParams(0, 0));
        control.button.addView(control.label);
        control.button.setOnClickListener(view -> {
            actions.accept(action(id, "activate"));
            if (tool.isEmpty()) dismissPanel();
            else openPanel(id, tool, view);
        });
        return control;
    }

    private void setAppearance(Control control, boolean selected, boolean enabled) {
        control.painted = true;
        control.button.setSelected(selected);
        control.button.setEnabled(enabled);
        control.button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x22000000),
            background(selected ? Color.rgb(3, 104, 255) : Color.TRANSPARENT), background(Color.WHITE)));
        control.label.setTextColor(!enabled ? Color.rgb(151, 151, 151) : selected ? Color.WHITE : Color.BLACK);
    }

    private void updateIcon(Control control) {
        try {
            control.icon.setImageDrawable(control.svg.isEmpty() ? null :
                new PictureDrawable(SVG.getFromString(control.svg).renderToPicture()));
        } catch (SVGParseException unavailable) {
            control.icon.setImageDrawable(null);
        }
    }

    private void openPanel(String id, String tool, View anchor) {
        boolean openAgain = !id.equals(panelId);
        dismissPanel();
        if (!openAgain || layout == null || activity.isFinishing()) return;
        JSONObject labels = layout.optJSONObject("labels");
        if (labels == null) return;
        VisualDialog dialog = new VisualDialog(activity) {
            @Override public boolean onTouchEvent(MotionEvent event) {
                if (event.getActionMasked() == MotionEvent.ACTION_OUTSIDE) {
                    dismiss();
                    return true;
                }
                return super.onTouchEvent(event);
            }
        };
        panel = dialog;
        panelId = id;
        LinearLayout content = new LinearLayout(activity);
        content.setOrientation(LinearLayout.VERTICAL);
        int padding = dp(12);
        content.setPadding(padding, padding, padding, padding);
        GradientDrawable background = new GradientDrawable();
        background.setColor(surfaceColor);
        background.setCornerRadius(dp(12));
        content.setBackground(background);
        boolean eraser = tool.equals("eraser");
        if (eraser) {
            LinearLayout modes = new LinearLayout(activity);
            modes.setOrientation(LinearLayout.HORIZONTAL);
            modes.addView(option(labels.optString("stroke"), id, "stroke"));
            modes.addView(option(labels.optString("region"), id, "region"));
            content.addView(modes);
        }
        String sliderAction = eraser ? "size" : "width";
        int minimum = eraser ? 12 : 1;
        int maximum = eraser ? 240 : 30;
        int value = (int)Math.round(layout.optDouble(eraser ? "eraserSize" : "penWidth", minimum));
        TextView sizeLabel = new TextView(activity);
        sizeLabel.setTextColor(Color.rgb(23, 33, 51));
        content.addView(sizeLabel);
        SeekBar slider = new SeekBar(activity);
        slider.setContentDescription(labels.optString(sliderAction));
        slider.setMax(maximum - minimum);
        slider.setProgress(Math.max(0, Math.min(maximum, value) - minimum));
        String label = labels.optString(sliderAction);
        sizeLabel.setText(label + "  " + (slider.getProgress() + minimum));
        slider.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onStartTrackingTouch(SeekBar ignored) {}
            @Override public void onStopTrackingTouch(SeekBar ignored) {}
            @Override public void onProgressChanged(SeekBar view, int progress, boolean fromUser) {
                int next = progress + minimum;
                sizeLabel.setText(label + "  " + next);
                if (fromUser) actions.accept(action(id, sliderAction).put("value", next));
            }
        });
        content.addView(slider);
        content.addView(option(labels.optString("settings"), id, "settings"));
        dialog.setContentView(content);
        dialog.setCanceledOnTouchOutside(true);
        dialog.setOnDismissListener(ignored -> { if (panel == dialog) { panel = null; panelId = null; } });
        dialog.show();
        Window window = dialog.getWindow();
        if (window == null) return;
        window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
        window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
        window.addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL | WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH);
        int[] position = new int[2];
        anchor.getLocationInWindow(position);
        int width = Math.min(host.getWidth(), dp(288));
        WindowManager.LayoutParams attributes = window.getAttributes();
        attributes.gravity = Gravity.BOTTOM | Gravity.LEFT;
        attributes.x = Math.max(0, Math.min(host.getWidth() - width, position[0] + anchor.getWidth() / 2 - width / 2));
        attributes.y = Math.max(0, host.getHeight() - position[1]) + dp(4);
        attributes.width = width;
        attributes.height = WindowManager.LayoutParams.WRAP_CONTENT;
        window.setAttributes(attributes);
    }

    private Button option(String label, String id, String operation) {
        Button button = new Button(activity);
        button.setText(label);
        button.setAllCaps(false);
        button.setOnClickListener(view -> {
            dismissPanel();
            actions.accept(action(id, operation));
        });
        return button;
    }

    private JSObject action(String id, String action) {
        JSObject event = new JSObject().put("owner", owner).put("id", id).put("action", action);
        Control control = controls.get(id);
        if (scroller != null && control != null && control.button.getParent() == track) {
            event.put("scroll", scroller.getScrollX() / scale);
        }
        if (toolboxScroll != null && control != null && control.button.getParent() == toolboxContent) {
            event.put("scroll", toolboxScroll.getScrollY() / scale);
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

    void dismissPanel() {
        if (panel != null) {
            VisualDialog old = panel;
            panel = null;
            panelId = null;
            old.dismiss();
        }
    }

    void clear() {
        dismissPanel();
        for (Control control : controls.values()) detach(control.button);
        controls.clear();
        for (View surface : surfaces) host.removeView(surface);
        surfaces.clear();
        removeTrack();
        removeToolbox();
        hit.setEmpty();
        owner = "";
        layout = null;
    }

    private int dp(int size) { return Math.round(size * activity.getResources().getDisplayMetrics().density); }
    private int pixels(double css) { return (int)Math.round(css * scale); }
}
