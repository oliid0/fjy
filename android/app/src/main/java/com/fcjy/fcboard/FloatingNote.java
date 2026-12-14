package com.fcjy.fcboard;

import android.content.Context;
import android.graphics.*;
import android.util.DisplayMetrics;
import android.util.SparseArray;
import android.view.*;
import android.widget.*;
import com.getcapacitor.PluginCall;

/** A user-pinned note owns only its own bitmap, never an image of another app. */
final class FloatingNote extends LinearLayout {
    private final WindowManager manager;
    private final WindowManager.LayoutParams bounds;
    private final Bitmap image;
    private final Paint pen = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint clear = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final SparseArray<PointF> contacts = new SparseArray<>();
    private final ImageView paper;
    private final Canvas canvas;
    private boolean erase, moving;
    private float startX, startY;

    FloatingNote(Context context, PluginCall call, Bitmap bitmap, Runnable close) {
        super(context);
        image = bitmap;
        canvas = new Canvas(image);
        manager = context.getSystemService(WindowManager.class);
        DisplayMetrics metrics = context.getResources().getDisplayMetrics();
        int bar = Math.round(36 * metrics.density);
        float scale = metrics.widthPixels / Math.max(1f, call.getFloat("viewport", 1f));
        int width = Math.min(metrics.widthPixels, Math.max(4 * bar, Math.round(call.getFloat("width", 0f) * scale)));
        int height = Math.min(metrics.heightPixels - bar, Math.max(2 * bar, Math.round(call.getFloat("height", 0f) * scale)));
        bounds = new WindowManager.LayoutParams(width, height + bar,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT);
        bounds.gravity = Gravity.TOP | Gravity.LEFT;
        bounds.x = Math.round(call.getFloat("x", 0f) * scale);
        bounds.y = Math.round(call.getFloat("y", 0f) * scale) - bar;
        clamp();
        setOrientation(VERTICAL);
        setBackgroundColor(0xfff8dc42);
        LinearLayout header = new LinearLayout(context);
        header.setBackgroundColor(0xffffeb89);
        TextView grip = button("⠿", call.getString("title", ""));
        grip.setOnTouchListener((view, event) -> {
            switch (event.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    startX = event.getRawX() - bounds.x;
                    startY = event.getRawY() - bounds.y;
                    break;
                case MotionEvent.ACTION_MOVE:
                case MotionEvent.ACTION_UP:
                    bounds.x = Math.round(event.getRawX() - startX);
                    bounds.y = Math.round(event.getRawY() - startY);
                    clamp();
                    if (!moving) {
                        moving = true;
                        postOnAnimation(() -> {
                            moving = false;
                            if (isAttachedToWindow()) manager.updateViewLayout(this, bounds);
                        });
                    }
                    break;
            }
            return true;
        });
        header.addView(grip, new LinearLayout.LayoutParams(0, bar, 1));
        TextView eraser = button("◇", call.getString("eraser", ""));
        eraser.setOnClickListener(view -> {
            erase = !erase;
            eraser.setBackgroundColor(erase ? 0x33000000 : Color.TRANSPARENT);
        });
        header.addView(eraser, bar, bar);
        TextView dismiss = button("×", call.getString("dismiss", ""));
        dismiss.setOnClickListener(view -> close.run());
        header.addView(dismiss, bar, bar);
        addView(header, LayoutParams.MATCH_PARENT, bar);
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
        paper = new ImageView(context);
        paper.setScaleType(ImageView.ScaleType.FIT_XY);
        paper.setImageBitmap(image);
        paper.setOnTouchListener((view, event) -> drawSamples(event));
        addView(paper, LayoutParams.MATCH_PARENT, height);
    }

    private TextView button(String text, String label) {
        TextView view = new TextView(getContext());
        view.setText(text);
        view.setTextSize(22);
        view.setGravity(Gravity.CENTER);
        view.setTextColor(0xff393018);
        view.setContentDescription(label);
        return view;
    }

    private void clamp() {
        DisplayMetrics screen = getResources().getDisplayMetrics();
        bounds.x = Math.max(0, Math.min(screen.widthPixels - bounds.width, bounds.x));
        bounds.y = Math.max(0, Math.min(screen.heightPixels - bounds.height, bounds.y));
    }

    private boolean drawSamples(MotionEvent event) {
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_CANCEL) { contacts.clear(); return true; }
        canvas.save();
        canvas.scale((float) image.getWidth() / paper.getWidth(), (float) image.getHeight() / paper.getHeight());
        for (int i = 0; i < event.getPointerCount(); i++) {
            int id = event.getPointerId(i);
            PointF last = contacts.get(id);
            Paint paint = erase || event.getToolType(i) == MotionEvent.TOOL_TYPE_ERASER ? clear : pen;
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
        if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_POINTER_UP)
            contacts.remove(event.getPointerId(event.getActionIndex()));
        paper.invalidate();
        return true;
    }

    void show() { manager.addView(this, bounds); }
    void remove() { if (getParent() != null) manager.removeViewImmediate(this); }
}
