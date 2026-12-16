package com.fcjy.fcboard;

import android.graphics.Bitmap;
import android.graphics.Color;
import android.opengl.EGL14;
import android.opengl.EGLConfig;
import android.opengl.EGLContext;
import android.opengl.EGLDisplay;
import android.opengl.EGLSurface;
import android.opengl.GLES20;
import android.opengl.GLUtils;
import android.view.Surface;
import androidx.annotation.OptIn;
import androidx.media3.common.util.GlProgram;
import androidx.media3.common.util.GlUtil;
import androidx.media3.common.util.UnstableApi;
import java.nio.FloatBuffer;
import java.util.ArrayDeque;
import java.util.BitSet;

/** Owns the ink surface's OpenGL context on its presentation thread. */
@OptIn(markerClass = UnstableApi.class)
final class NativeInkOutput {
    private final Surface target;
    private EGLDisplay display = EGL14.EGL_NO_DISPLAY;
    private EGLContext context = EGL14.EGL_NO_CONTEXT;
    private EGLSurface window = EGL14.EGL_NO_SURFACE;
    private GlProgram program;
    private FloatBuffer vertices;
    private int width, height, postedColor;
    private static final int EGL_BUFFER_AGE = 0x313D;
    private final int[] age = new int[1];
    private boolean queryAge, swapDamageSupported, unpackRows;
    private final ArrayDeque<BitSet> history = new ArrayDeque<>();
    private int[] bufferDamage = new int[0];
    private Object uploadedToken;
    private Bitmap[] uploaded = new Bitmap[0];
    private int[] textures = new int[0];

    NativeInkOutput(Surface target) { this.target = target; }

    void prepare() {
        if (program != null) return;
        try {
            initialize();
        } catch (GlUtil.GlException | IllegalArgumentException | IllegalStateException unavailable) {
            // A surface can be resized or destroyed during eager setup. The
            // first real frame uses the same initialization and retry path.
            reset();
        }
    }

    private void initialize() throws GlUtil.GlException {
        display = GlUtil.getDefaultEglDisplay();
        EGLConfig[] configurations = new EGLConfig[1];
        int[] count = new int[1];
        GlUtil.checkGlException(EGL14.eglChooseConfig(display, GlUtil.EGL_CONFIG_ATTRIBUTES_RGBA_8888,
            0, configurations, 0, 1, count, 0) && count[0] > 0, "Ink surface requires RGBA8888");
        EGLConfig configuration = configurations[0];
        context = EGL14.eglCreateContext(display, configuration, EGL14.EGL_NO_CONTEXT,
            new int[]{EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE}, 0);
        GlUtil.checkGlException(!EGL14.EGL_NO_CONTEXT.equals(context), "Unable to create ink context");
        window = EGL14.eglCreateWindowSurface(display, configuration, target, new int[]{EGL14.EGL_NONE}, 0);
        GlUtil.checkGlException(!EGL14.EGL_NO_SURFACE.equals(window), "Unable to attach ink surface");
        GlUtil.checkGlException(EGL14.eglMakeCurrent(display, window, window, context), "Unable to bind ink surface");
        String extensions = " " + EGL14.eglQueryString(display, EGL14.EGL_EXTENSIONS) + " ";
        queryAge = extensions.contains(" EGL_EXT_buffer_age ") || extensions.contains(" EGL_KHR_partial_update ");
        swapDamageSupported = extensions.contains(" EGL_KHR_swap_buffers_with_damage ") && PatchLibrary.AVAILABLE;
        String glExtensions = " " + GLES20.glGetString(GLES20.GL_EXTENSIONS) + " ";
        unpackRows = glExtensions.contains(" GL_EXT_unpack_subimage ");
        program = new GlProgram(
            "attribute vec2 point; attribute vec2 coord; varying vec2 uv; void main() { uv = coord; gl_Position = vec4(point, 0., 1.); }",
            "precision mediump float; varying vec2 uv; uniform sampler2D image; void main() { gl_FragColor = texture2D(image, uv); }");
        vertices = GlUtil.createBuffer(new float[]{
            -1, -1, 0, 1, 1, -1, 1, 1,
            -1,  1, 0, 0, 1,  1, 1, 0,
        });
        int point = program.getAttributeArrayLocationAndEnable("point");
        int coordinate = program.getAttributeArrayLocationAndEnable("coord");
        GLES20.glVertexAttribPointer(point, 2, GLES20.GL_FLOAT, false, 16, vertices);
        vertices.position(2);
        GLES20.glVertexAttribPointer(coordinate, 2, GLES20.GL_FLOAT, false, 16, vertices);
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
        GLES20.glUniform1i(program.getUniformLocation("image"), 0);
        GLES20.glDisable(GLES20.GL_DITHER);
    }

    NativeInkFrame present(java.util.function.Supplier<NativeInkFrame> latest) throws GlUtil.GlException {
        if (program == null) initialize();
        int bufferAge = 0;
        if (queryAge && !history.isEmpty()) {
            if (EGL14.eglQuerySurface(display, window, EGL_BUFFER_AGE, age, 0)) bufferAge = age[0];
            else {
                EGL14.eglGetError();
                queryAge = false;
            }
        }
        // Acquire can wait for SurfaceFlinger. Sample the mailbox afterwards
        // so time spent waiting does not turn into visible pen lag.
        NativeInkFrame frame = latest.get();
        if (frame == null) return null;
        boolean resized = width != frame.width || height != frame.height;
        if (resized) {
            GLES20.glDeleteTextures(textures.length, textures, 0);
            textures = new int[frame.tileCount()];
            uploaded = new Bitmap[frame.tileCount()];
            bufferDamage = new int[4 * textures.length];
            history.clear();
            bufferAge = 0;
            width = frame.width;
            height = frame.height;
        }
        // Compare against the last actual swap, including skipped producer
        // frames and tiles that have returned to the background color.
        BitSet changed = new BitSet(textures.length);
        if (history.isEmpty() || postedColor != frame.baseColor) changed.set(0, textures.length);
        else for (int i = 0; i < textures.length; i++) {
            if (frame.tileAt(i) != uploaded[i]) changed.set(i);
        }
        BitSet repaint = repairTiles(changed, history, bufferAge, textures.length);
        android.os.Trace.beginSection("NativeInk.composeSurface");
        try {
            draw(frame, repaint);
        } finally {
            android.os.Trace.endSection();
        }
        android.os.Trace.beginSection("NativeInk.swap");
        try {
            if (!swap(frame, changed)) {
                GlUtil.checkEglException("Unable to post ink frame");
                throw new GlUtil.GlException("Unable to post ink frame");
            }
        } finally {
            android.os.Trace.endSection();
        }
        postedColor = frame.baseColor;
        history.addFirst(changed);
        if (history.size() > 4) history.removeLast();
        return frame;
    }

    static BitSet repairTiles(BitSet changed, ArrayDeque<BitSet> history, int age, int count) {
        BitSet repaint = (BitSet) changed.clone();
        if (age < 1 || age > history.size() + 1) repaint.set(0, count);
        else for (BitSet prior : history) {
            if (--age == 0) break;
            repaint.or(prior);
        }
        return repaint;
    }

    private void draw(NativeInkFrame frame, BitSet repaint) throws GlUtil.GlException {
        int color = frame.baseColor;
        float alpha = Color.alpha(color) / 255f;
        GLES20.glClearColor(Color.red(color) * alpha / 255, Color.green(color) * alpha / 255,
            Color.blue(color) * alpha / 255, alpha);
        boolean full = repaint.cardinality() == textures.length;
        if (full) GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT);
        for (int index = repaint.nextSetBit(0); index >= 0; index = repaint.nextSetBit(index + 1)) {
            Bitmap tile = frame.tileAt(index);
            int left = (index % frame.columns) * NativeInkFrame.TILE;
            int top = (index / frame.columns) * NativeInkFrame.TILE;
            int tileWidth = Math.min(NativeInkFrame.TILE, width - left);
            int tileHeight = Math.min(NativeInkFrame.TILE, height - top);
            int bottom = height - top - tileHeight;
            if (tile == null) {
                if (!full) {
                    GLES20.glEnable(GLES20.GL_SCISSOR_TEST);
                    GLES20.glScissor(left, bottom, tileWidth, tileHeight);
                    GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT);
                    GLES20.glDisable(GLES20.GL_SCISSOR_TEST);
                }
                if (textures[index] != 0) {
                    GLES20.glDeleteTextures(1, textures, index);
                    textures[index] = 0;
                    uploaded[index] = null;
                }
                continue;
            }
            if (textures[index] == 0) {
                textures[index] = GlUtil.createTexture(tile);
            } else {
                GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, textures[index]);
                if (tile != uploaded[index]) {
                    android.graphics.Rect patch = frame.uploadPatch(index, uploadedToken);
                    if (patch == null || patch.width() * patch.height() > tileWidth * tileHeight / 2
                            || !PatchLibrary.AVAILABLE || !uploadPatch(tile,
                                patch.left - left, patch.top - top, patch.width(), patch.height(), unpackRows)) {
                        GLUtils.texSubImage2D(GLES20.GL_TEXTURE_2D, 0, 0, 0, tile);
                    }
                }
            }
            uploaded[index] = tile;
            GLES20.glViewport(left, bottom, tileWidth, tileHeight);
            GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
        }
        GlUtil.checkGlError();
        uploadedToken = frame.token;
    }

    static int damageRectangles(BitSet damage, int columns, int width, int height, int[] rectangles) {
        int offset = 0;
        int size = NativeInkFrame.TILE;
        for (int first = damage.nextSetBit(0); first >= 0; ) {
            int row = first / columns;
            int end = Math.min(damage.nextClearBit(first), (row + 1) * columns);
            int left = (first % columns) * size;
            int top = row * size;
            int bottom = Math.min(height, top + size);
            int right = Math.min(width, (end - row * columns) * size);
            rectangles[offset++] = left;
            rectangles[offset++] = height - bottom;
            rectangles[offset++] = right - left;
            rectangles[offset++] = bottom - top;
            first = damage.nextSetBit(end);
        }
        return offset / 4;
    }

    private boolean swap(NativeInkFrame frame, BitSet changed) {
        if (swapDamageSupported && !changed.isEmpty() && changed.cardinality() < textures.length) {
            // Relative to the last posted frame. The extra repaint required by
            // buffer age is only for the back buffer and never enters this hint.
            int count = damageRectangles(changed, frame.columns, width, height, bufferDamage);
            if (swapBuffersWithDamage(display.getNativeHandle(), window.getNativeHandle(),
                    bufferDamage, count)) return true;
            EGL14.eglGetError();
            swapDamageSupported = false;
        }
        return EGL14.eglSwapBuffers(display, window);
    }

    private static native boolean uploadPatch(Bitmap tile, int x, int y, int width, int height, boolean unpackRows);
    private static native boolean swapBuffersWithDamage(long display, long surface,
        int[] rectangles, int count);

    private static final class PatchLibrary {
        static final boolean AVAILABLE;
        static {
            boolean loaded = false;
            try {
                System.loadLibrary("ink_egl");
                loaded = true;
            } catch (UnsatisfiedLinkError unavailable) {
                android.util.Log.w("NativeInk", "Partial texture upload unavailable", unavailable);
            }
            AVAILABLE = loaded;
        }
    }

    void reset() {
        if (!EGL14.EGL_NO_DISPLAY.equals(display)) {
            EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT);
            if (!EGL14.EGL_NO_SURFACE.equals(window)) EGL14.eglDestroySurface(display, window);
            if (!EGL14.EGL_NO_CONTEXT.equals(context)) EGL14.eglDestroyContext(display, context);
            EGL14.eglReleaseThread();
            EGL14.eglTerminate(display);
        }
        display = EGL14.EGL_NO_DISPLAY;
        context = EGL14.EGL_NO_CONTEXT;
        window = EGL14.EGL_NO_SURFACE;
        program = null;
        vertices = null;
        history.clear();
        uploadedToken = null;
        uploaded = new Bitmap[0];
        textures = new int[0];
        width = height = 0;
    }

    void release() {
        reset();
        target.release();
    }
}
