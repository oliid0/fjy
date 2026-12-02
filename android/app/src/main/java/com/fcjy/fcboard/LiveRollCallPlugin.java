package com.fcjy.fcboard;

import android.Manifest;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Size;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.TextView;

import androidx.annotation.OptIn;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.ExperimentalGetImage;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.Preview;
import androidx.camera.core.UseCaseGroup;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.view.PreviewView;
import androidx.camera.view.TransformExperimental;
import androidx.camera.view.transform.CoordinateTransform;
import androidx.camera.view.transform.ImageProxyTransformFactory;
import androidx.camera.view.transform.OutputTransform;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.face.Face;
import com.google.mlkit.vision.face.FaceDetection;
import com.google.mlkit.vision.face.FaceDetector;
import com.google.mlkit.vision.face.FaceDetectorOptions;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ThreadLocalRandom;

@CapacitorPlugin(name = "LiveRollCall", permissions = {
    @Permission(alias = "camera", strings = {Manifest.permission.CAMERA})
})
public class LiveRollCallPlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private PluginCall owner;
    private FrameLayout stage;
    private PreviewView previewView;
    private View box;
    private TextView hint;
    private ProcessCameraProvider provider;
    private Preview preview;
    private ImageAnalysis analysis;
    private FaceDetector detector;
    private boolean rolling;
    private ImageProxy displayed;
    private Rect selected;
    private boolean freeze;
    private Integer selectedId;
    private final java.util.concurrent.ExecutorService encoder = java.util.concurrent.Executors.newSingleThreadExecutor();
    private final Runnable advance = this::releaseFrame;

    @PluginMethod public void open(PluginCall call) {
        main.post(() -> {
            end(null, null);
            owner = call;
            if (getPermissionState("camera") == PermissionState.GRANTED) begin(call);
            else requestPermissionForAlias("camera", call, "permission");
        });
    }

    @PermissionCallback private void permission(PluginCall call) {
        main.post(() -> {
            if (owner != call) return;
            if (getPermissionState("camera") == PermissionState.GRANTED) begin(call);
            else end(null, call.getString("denied"));
        });
    }

    private void begin(PluginCall call) {
        try {
            FrameLayout root = getActivity().findViewById(android.R.id.content);
            stage = new FrameLayout(getActivity());
            previewView = new PreviewView(getActivity());
            previewView.setImplementationMode(PreviewView.ImplementationMode.COMPATIBLE);
            stage.addView(previewView);
            box = new View(getActivity());
            GradientDrawable border = new GradientDrawable();
            border.setColor(Color.TRANSPARENT);
            border.setStroke(Math.max(2, Math.round(getContext().getResources().getDisplayMetrics().density * 2)), 0xff278dff);
            box.setBackground(border);
            box.setVisibility(View.INVISIBLE);
            stage.addView(box);
            hint = new TextView(getActivity());
            hint.setTextColor(Color.WHITE);
            hint.setBackgroundColor(0x88000000);
            hint.setGravity(Gravity.CENTER);
            hint.setText(call.getString("start"));
            stage.addView(hint, new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM));
            stage.setOnClickListener(v -> {
                if (displayed != null && selected != null) capture(call);
                else if (rolling && selected != null) freeze = true;
                else {
                    rolling = true;
                    hint.setText(call.getString("waiting"));
                }
            });
            root.addView(stage);
            place(call.getObject("bounds"));
            var future = ProcessCameraProvider.getInstance(getActivity());
            future.addListener(() -> {
                if (owner != call) return;
                try {
                    provider = future.get();
                    previewView.post(() -> bind(call));
                } catch (Exception error) { end(null, error.toString()); }
            }, ContextCompat.getMainExecutor(getActivity()));
        } catch (RuntimeException error) { end(null, error.toString()); }
    }

    private void bind(PluginCall call) {
        if (owner != call) return;
        if (previewView.getViewPort() == null) {
            previewView.postOnAnimation(() -> bind(call));
            return;
        }
        try {
            CameraSelector camera = provider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA)
                ? CameraSelector.DEFAULT_FRONT_CAMERA : CameraSelector.DEFAULT_BACK_CAMERA;
            preview = new Preview.Builder().build();
            preview.setSurfaceProvider(previewView.getSurfaceProvider());
            analysis = new ImageAnalysis.Builder().setTargetResolution(new Size(640, 480))
                .setTargetRotation(previewView.getDisplay().getRotation())
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build();
            detector = FaceDetection.getClient(new FaceDetectorOptions.Builder()
                .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_FAST).enableTracking().build());
            analysis.setAnalyzer(ContextCompat.getMainExecutor(getActivity()), frame -> analyze(call, frame));
            provider.bindToLifecycle(getActivity(), camera, new UseCaseGroup.Builder()
                .setViewPort(previewView.getViewPort()).addUseCase(preview).addUseCase(analysis).build());
        } catch (Exception error) { end(null, error.toString()); }
    }

    @OptIn(markerClass = {ExperimentalGetImage.class, TransformExperimental.class})
    private void analyze(PluginCall call, ImageProxy frame) {
        if (owner != call || !rolling || frame.getImage() == null) {
            frame.close();
            return;
        }
        try {
            detector.process(InputImage.fromMediaImage(frame.getImage(), frame.getImageInfo().getRotationDegrees()))
                .addOnCompleteListener(task -> {
                    try {
                        if (owner != call) return;
                        if (!task.isSuccessful()) {
                            end(null, call.getString("unavailable"));
                            return;
                        }
                        OutputTransform target = previewView.getOutputTransform();
                        if (target == null) return;
                        ImageProxyTransformFactory factory = new ImageProxyTransformFactory();
                        // ML Kit returns box coordinates in the upright image.
                        factory.setUsingRotationDegrees(true);
                        CoordinateTransform transform = new CoordinateTransform(factory.getOutputTransform(frame), target);
                        List<Face> visible = new ArrayList<>();
                        RectF area = new RectF(0, 0, stage.getWidth(), stage.getHeight());
                        for (Face face : task.getResult()) {
                            Rect faceBox = face.getBoundingBox();
                            RectF mapped = new RectF(faceBox);
                            transform.mapRect(mapped);
                            if (area.contains(mapped.centerX(), mapped.centerY())) visible.add(face);
                        }
                        Face choice = null;
                        if (freeze) {
                            for (Face face : visible) {
                                if (selectedId != null && selectedId.equals(face.getTrackingId())) choice = face;
                            }
                        } else if (!visible.isEmpty()) {
                            choice = visible.get(ThreadLocalRandom.current().nextInt(visible.size()));
                        }
                        if (choice == null) {
                            selected = null;
                            freeze = false;
                            box.setVisibility(View.INVISIBLE);
                            hint.setText(call.getString("waiting"));
                            return;
                        }
                        selected = choice.getBoundingBox();
                        selectedId = choice.getTrackingId();
                        RectF mapped = new RectF(selected);
                        transform.mapRect(mapped);
                        box.setX(mapped.left);
                        box.setY(mapped.top);
                        box.setLayoutParams(new FrameLayout.LayoutParams(Math.max(1, Math.round(mapped.width())),
                            Math.max(1, Math.round(mapped.height()))));
                        box.setVisibility(View.VISIBLE);
                        hint.setText(call.getString("stop"));
                        displayed = frame;
                        if (freeze) main.post(() -> { if (owner == call && displayed == frame) capture(call); });
                        else main.postDelayed(advance, 140);
                    } catch (RuntimeException error) { end(null, error.toString()); }
                    finally { if (displayed != frame) frame.close(); }
                });
        } catch (RuntimeException error) {
            frame.close();
            end(null, error.toString());
        }
    }

    private void capture(PluginCall call) {
        try {
            Rect crop = new Rect(selected);
            crop.inset(-Math.round(crop.width() * .25f), -Math.round(crop.height() * .25f));
            int width = displayed.getWidth();
            int height = displayed.getHeight();
            Matrix rotation = new Matrix();
            rotation.setRotate(displayed.getImageInfo().getRotationDegrees());
            RectF upright = new RectF(0, 0, width, height);
            rotation.mapRect(upright);
            Matrix toUpright = new Matrix(rotation);
            toUpright.postTranslate(-upright.left, -upright.top);
            Matrix toSensor = new Matrix();
            toUpright.invert(toSensor);
            RectF sensorBox = new RectF(crop);
            toSensor.mapRect(sensorBox);
            sensorBox.roundOut(crop);
            if (!crop.intersect(0, 0, width, height)) {
                releaseFrame();
                return;
            }
            Bitmap frame = displayed.toBitmap();
            Bitmap portrait = null;
            try {
                portrait = Bitmap.createBitmap(frame, crop.left, crop.top, crop.width(), crop.height(), rotation, true);
            } finally {
                if (frame != portrait) frame.recycle();
            }
            Bitmap selectedPortrait = portrait;
            rolling = false;
            freeze = false;
            stage.setOnClickListener(null);
            float originX = (box.getX() + box.getWidth() / 2f) / stage.getWidth();
            float originY = (box.getY() + box.getHeight() / 2f) / stage.getHeight();
            releaseFrame();
            encoder.execute(() -> {
                try {
                    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                    if (!selectedPortrait.compress(Bitmap.CompressFormat.JPEG, 85, bytes)) throw new IllegalStateException();
                    JSObject result = new JSObject();
                    result.put("image", "data:image/jpeg;base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP));
                    result.put("x", originX);
                    result.put("y", originY);
                    main.post(() -> { if (owner == call) end(result, null); });
                } catch (RuntimeException error) {
                    main.post(() -> { if (owner == call) end(null, call.getString("unavailable")); });
                } finally { selectedPortrait.recycle(); }
            });
        } catch (RuntimeException error) { end(null, call.getString("unavailable")); }
    }

    private void place(JSObject bounds) {
        if (stage == null || bounds == null) return;
        View web = getBridge().getWebView();
        FrameLayout root = getActivity().findViewById(android.R.id.content);
        int[] origin = new int[2], webOrigin = new int[2];
        web.getLocationInWindow(webOrigin);
        root.getLocationInWindow(origin);
        double scale = web.getWidth() / Math.max(1, bounds.optDouble("viewport"));
        FrameLayout.LayoutParams layout = new FrameLayout.LayoutParams(
            (int)Math.round(bounds.optDouble("width") * scale), (int)Math.round(bounds.optDouble("height") * scale));
        layout.gravity = Gravity.TOP | Gravity.LEFT;
        layout.leftMargin = webOrigin[0] - origin[0] + (int)Math.round(bounds.optDouble("x") * scale);
        layout.topMargin = webOrigin[1] - origin[1] + (int)Math.round(bounds.optDouble("y") * scale);
        stage.setLayoutParams(layout);
    }

    private boolean matches(PluginCall call) {
        return owner != null && owner.getString("session", "").equals(call.getString("session"));
    }
    @PluginMethod public void resize(PluginCall call) {
        main.post(() -> { if (matches(call)) place(call.getObject("bounds")); call.resolve(); });
    }
    @PluginMethod public void close(PluginCall call) {
        main.post(() -> { if (matches(call)) end(null, null); call.resolve(); });
    }
    private void releaseFrame() {
        main.removeCallbacks(advance);
        if (displayed != null) displayed.close();
        displayed = null;
    }
    private void end(JSObject result, String error) {
        PluginCall call = owner;
        owner = null;
        rolling = false;
        releaseFrame();
        selected = null;
        selectedId = null;
        freeze = false;
        if (analysis != null) analysis.clearAnalyzer();
        if (provider != null && analysis != null && preview != null) provider.unbind(analysis, preview);
        if (detector != null) detector.close();
        if (stage != null && stage.getParent() instanceof FrameLayout) ((FrameLayout)stage.getParent()).removeView(stage);
        analysis = null;
        preview = null;
        detector = null;
        provider = null;
        stage = null;
        previewView = null;
        hint = null;
        box = null;
        if (call != null) {
            if (error != null) call.reject(error);
            else call.resolve(result == null ? new JSObject() : result);
        }
    }
    @Override protected void handleOnStop() { end(null, null); }
    @Override protected void handleOnDestroy() { end(null, null); encoder.shutdown(); }
}
