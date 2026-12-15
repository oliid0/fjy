package com.fcjy.fcboard;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.PointF;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.util.SparseArray;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.WindowManager;
import android.view.View;
import android.view.ViewConfiguration;
import com.getcapacitor.JSObject;
import android.widget.FrameLayout;
import android.widget.ImageView;
import com.getcapacitor.PluginCall;

/** A background copy at the same screen position and with the same bitmap as the board note. */
final class FloatingNote extends FrameLayout {
    private final WindowManager manager;
    private final WindowManager.LayoutParams bounds;
    private final Bitmap image;
    private final Paint pen = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint clear = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final SparseArray<PointF> contacts = new SparseArray<>();
    private final ImageView paper;
    private final Canvas canvas;
    private final boolean erase, palmEnabled;
    private final float palmThreshold;
    private boolean changed, moved;
    private final float scale;
    private final int originX, originY;

    FloatingNote(Context context, PluginCall call, Bitmap bitmap, float scale, int[] origin, Runnable close) {
        super(context);
        this.scale = scale;
        originX = origin[0];
        originY = origin[1];
        image = bitmap;
        canvas = new Canvas(image);
        manager = context.getSystemService(WindowManager.class);
        int width = Math.round(call.getFloat("width", 0f) * scale);
        int height = Math.round(call.getFloat("height", 0f) * scale);
        if (width < 1 || height < 1 || width > 8192 || height > 8192) {
            throw new IllegalArgumentException("Invalid note bounds");
        }
        bounds = new WindowManager.LayoutParams(width, height, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT);
        bounds.gravity = Gravity.TOP | Gravity.LEFT;
        bounds.x = origin[0] + Math.round(call.getFloat("x", 0f) * scale);
        bounds.y = origin[1] + Math.round(call.getFloat("y", 0f) * scale);
        setBackgroundColor(0xfff8dc42);
        pen.setColor(Color.parseColor(call.getString("color", "#000000")));
        pen.setAlpha(Math.round(255 * call.getFloat("alpha", 1f)));
        pen.setStrokeWidth(call.getFloat("pen", 2f) * scale);
        pen.setStrokeCap(Paint.Cap.ROUND);
        if (call.getBoolean("dashed", false)) {
            float unit = pen.getStrokeWidth();
            pen.setPathEffect(new DashPathEffect(new float[]{3 * unit, 2 * unit}, 0));
        }
        clear.setStrokeWidth(call.getFloat("rubber", 60f) * scale);
        clear.setStrokeCap(Paint.Cap.ROUND);
        clear.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.CLEAR));
        erase = call.getBoolean("erase", false);
        palmEnabled = call.getBoolean("palmEnabled", true);
        palmThreshold = call.getFloat("palmThreshold", 36f) * scale;
        paper = new ImageView(context);
        paper.setScaleType(ImageView.ScaleType.FIT_XY);
        paper.setImageBitmap(image);
        paper.setOnTouchListener((view, event) -> drawSamples(event));
        addView(paper, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));

        ImageView dismiss = addHandle(context, false, R.drawable.fc_note_close);
        dismiss.setContentDescription(call.getString("dismiss", ""));
        dismiss.setOnClickListener(view -> close.run());
        ImageView resize = addHandle(context, true, R.drawable.fc_note_resize);
        resize.setContentDescription(call.getString("resize", ""));
    }

    private ImageView addHandle(Context context, boolean resize, int drawable) {
        ImageView handle = new ImageView(context);
        handle.setScaleType(ImageView.ScaleType.FIT_XY);
        handle.setImageResource(drawable);
        handle.setAlpha(0.55f);
        int icon = Math.round(18 * scale);
        int target = Math.round(30 * scale);
        int right = resize ? 0 : Math.round(2 * scale);
        int top = resize ? target - icon : Math.round(scale);
        handle.setPadding(target - icon - right, top, right, target - icon - top);
        handle.setOnTouchListener(new Handle(resize));
        addView(handle, new LayoutParams(target, target, Gravity.RIGHT | (resize ? Gravity.BOTTOM : Gravity.TOP)));
        return handle;
    }

    private final class Handle implements View.OnTouchListener {
        private final boolean resize;
        private final int slop = ViewConfiguration.get(getContext()).getScaledTouchSlop();
        private int x, y, width, height;
        private float startX, startY;
        private boolean dragging;
        Handle(boolean resize) { this.resize = resize; }

        @Override public boolean onTouch(View view, MotionEvent event) {
            int action = event.getActionMasked();
            if (action == MotionEvent.ACTION_DOWN) {
                startX = event.getRawX(); startY = event.getRawY();
                x = bounds.x; y = bounds.y; width = bounds.width; height = bounds.height;
                dragging = false;
                return true;
            }
            if (action != MotionEvent.ACTION_MOVE && action != MotionEvent.ACTION_UP) return true;
            int dx = Math.round(event.getRawX() - startX), dy = Math.round(event.getRawY() - startY);
            if (!dragging && Math.hypot(dx, dy) <= slop) {
                if (!resize && action == MotionEvent.ACTION_UP) view.performClick();
                return true;
            }
            dragging = true;
            int right = getResources().getDisplayMetrics().widthPixels;
            int bottom = getResources().getDisplayMetrics().heightPixels;
            if (resize) {
                bounds.width = Math.min(right - x, Math.max(Math.round(96 * scale), width + dx));
                bounds.height = Math.min(bottom - y, Math.max(Math.round(80 * scale), height + dy));
            } else {
                bounds.x = Math.max(0, Math.min(right - width, x + dx));
                bounds.y = Math.max(0, Math.min(bottom - height, y + dy));
            }
            if (getParent() != null && bounds.width > 0 && bounds.height > 0) {
                manager.updateViewLayout(FloatingNote.this, bounds);
                moved = true;
            }
            return true;
        }
    }

    JSObject result() {
        JSObject result = new JSObject();
        if (moved) result.put("bounds", new JSObject()
            .put("x", (bounds.x - originX) / scale).put("y", (bounds.y - originY) / scale)
            .put("width", bounds.width / scale).put("height", bounds.height / scale));
        return result;
    }

    private boolean drawSamples(MotionEvent event) {
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_CANCEL) { contacts.clear(); return true; }
        canvas.save();
        canvas.scale((float) image.getWidth() / paper.getWidth(), (float) image.getHeight() / paper.getHeight());
        for (int i = 0; i < event.getPointerCount(); i++) {
            int id = event.getPointerId(i);
            PointF last = contacts.get(id);
            int tool = event.getToolType(i);
            boolean side = tool == MotionEvent.TOOL_TYPE_STYLUS && (event.getButtonState() & 34) != 0;
            boolean palm = palmEnabled && tool == MotionEvent.TOOL_TYPE_FINGER &&
                Math.min(event.getTouchMajor(i), event.getTouchMinor(i)) >= palmThreshold;
            Paint paint = erase || side || palm || tool == MotionEvent.TOOL_TYPE_ERASER ? clear : pen;
            if (last == null) {
                last = new PointF(event.getX(i), event.getY(i));
                contacts.put(id, last);
                canvas.drawPoint(last.x, last.y, paint);
            }
            for (int h = 0; h <= event.getHistorySize(); h++) {
                float x = h == event.getHistorySize() ? event.getX(i) : event.getHistoricalX(i, h);
                float y = h == event.getHistorySize() ? event.getY(i) : event.getHistoricalY(i, h);
                if (last.x != x || last.y != y) canvas.drawLine(last.x, last.y, x, y, paint);
                last.set(x, y);
            }
        }
        canvas.restore();
        if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_POINTER_UP) {
            contacts.remove(event.getPointerId(event.getActionIndex()));
        }
        changed = true;
        paper.postInvalidateOnAnimation();
        return true;
    }

    Bitmap updatedImage() { return changed ? image : null; }
    void show() { manager.addView(this, bounds); }
    void remove() { if (getParent() != null) manager.removeViewImmediate(this); }
}
