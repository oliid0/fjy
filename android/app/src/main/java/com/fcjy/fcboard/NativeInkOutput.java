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
    private static final int EGL_MUTABLE_RENDER_BUFFER_BIT_KHR = 0x1000;
    private static final int EGL_FRONT_BUFFER_AUTO_REFRESH_ANDROID = 0x314C;
    private boolean frontSupported, front, disableFront, invalidateBack;
    private static final int EGL_BUFFER_AGE = 0x313D;
    private static final int DAMAGE_HISTORY = 8;
    private final Surface target;
    private EGLDisplay display = EGL14.EGL_NO_DISPLAY;
    private EGLContext context = EGL14.EGL_NO_CONTEXT;
    private EGLSurface window = EGL14.EGL_NO_SURFACE;
    private GlProgram program;
    private FloatBuffer vertices;
    private boolean bufferAgeSupported;
    private boolean partialUpdateSupported;
    private boolean swapDamageSupported;
    private final int[] bufferAge = new int[1];
    private final ArrayDeque<BitSet> history = new ArrayDeque<>(DAMAGE_HISTORY);
    private int width, height, baseColor;
    private Object uploadedToken;
    private Bitmap[] uploaded = new Bitmap[0];
    private int[] textures = new int[0];
    private int[] bufferDamage = new int[0];

    NativeInkOutput(Surface target) { this.target = target; }

    static boolean supportsSharedInk(String hardware, String extensions) {
        // T7 (taishan, Mali-G52 r32p1) advertises both extensions but loses
        // untouched pixels while drawing and rejects queueBuffer in SHARED state.
        // Keep this Surface in back-buffer mode for its entire lifetime.
        return !"taishan".equalsIgnoreCase(hardware)
            && extensions.contains(" EGL_KHR_mutable_render_buffer ")
            && extensions.contains(" EGL_ANDROID_front_buffer_auto_refresh ");
    }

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
        String extensions = EGL14.eglQueryString(display, EGL14.EGL_EXTENSIONS);
        String extensionList = extensions == null ? "" : " " + extensions + " ";
        frontSupported = !disableFront && supportsSharedInk(android.os.Build.HARDWARE, extensionList);
        if (frontSupported) {
            int[] base = GlUtil.EGL_CONFIG_ATTRIBUTES_RGBA_8888;
            int[] attributes = java.util.Arrays.copyOf(base, base.length + 2);
            attributes[base.length - 1] = EGL14.EGL_SURFACE_TYPE;
            attributes[base.length] = EGL14.EGL_WINDOW_BIT | EGL_MUTABLE_RENDER_BUFFER_BIT_KHR;
            attributes[base.length + 1] = EGL14.EGL_NONE;
            frontSupported = EGL14.eglChooseConfig(display, attributes, 0, configurations, 0, 1, count, 0)
                && count[0] > 0;
            if (!frontSupported) EGL14.eglGetError();
        }
        if (!frontSupported) GlUtil.checkGlException(EGL14.eglChooseConfig(display, GlUtil.EGL_CONFIG_ATTRIBUTES_RGBA_8888,
            0, configurations, 0, 1, count, 0) && count[0] > 0, "Ink surface requires RGBA8888");
        EGLConfig configuration = configurations[0];
        context = EGL14.eglCreateContext(display, configuration, EGL14.EGL_NO_CONTEXT,
            new int[]{EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE}, 0);
        GlUtil.checkGlException(!EGL14.EGL_NO_CONTEXT.equals(context), "Unable to create ink context");
        window = EGL14.eglCreateWindowSurface(display, configuration, target, new int[]{EGL14.EGL_NONE}, 0);
        GlUtil.checkGlException(!EGL14.EGL_NO_SURFACE.equals(window), "Unable to attach ink surface");
        GlUtil.checkGlException(EGL14.eglMakeCurrent(display, window, window, context), "Unable to bind ink surface");
        bufferAgeSupported = extensionList.contains(" EGL_EXT_buffer_age ");
        // Keep the existing EXT path where the driver already supports it.
        partialUpdateSupported = !bufferAgeSupported && extensionList.contains(" EGL_KHR_partial_update ")
            && DamageSwapLibrary.AVAILABLE;
        swapDamageSupported = extensionList.contains(" EGL_KHR_swap_buffers_with_damage ")
            && DamageSwapLibrary.AVAILABLE;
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

    void present(NativeInkFrame frame) throws GlUtil.GlException {
        present(frame, false);
    }

    boolean isFrontBuffered() { return front; }

    private boolean beginFront() {
        if (!frontSupported) return false;
        if (!EGL14.eglSurfaceAttrib(display, window, EGL_FRONT_BUFFER_AUTO_REFRESH_ANDROID, EGL14.EGL_TRUE)
                || !EGL14.eglSurfaceAttrib(display, window, EGL14.EGL_RENDER_BUFFER, EGL14.EGL_SINGLE_BUFFER)) {
            EGL14.eglSurfaceAttrib(display, window, EGL_FRONT_BUFFER_AUTO_REFRESH_ANDROID, EGL14.EGL_FALSE);
            EGL14.eglGetError();
            frontSupported = false;
            disableFront = true;
            return false;
        }
        return true;
    }

    // A switch back only flushes the front buffer. The next back buffer
    // has undefined contents, including on drivers advertising buffer age.
    private void endFront() {
        if (!front) return;
        front = false;
        invalidateBack = true;
        history.clear();
        if (!EGL14.eglSurfaceAttrib(display, window, EGL_FRONT_BUFFER_AUTO_REFRESH_ANDROID, EGL14.EGL_FALSE)
                || !EGL14.eglSurfaceAttrib(display, window, EGL14.EGL_RENDER_BUFFER, EGL14.EGL_BACK_BUFFER)
                || !EGL14.eglSwapBuffers(display, window)) {
            disableFront = true;
            EGL14.eglGetError();
            reset();
        }
    }

    void settle(NativeInkFrame frame) throws GlUtil.GlException {
        // Draw the settled frame in back-buffer mode before another gesture can
        // enter front-buffer mode. An idle mode change alone leaves undefined
        // contents if the next operation immediately switches modes again.
        if (front) present(frame, false);
    }

    void present(NativeInkFrame frame, boolean live) throws GlUtil.GlException {
        if (front && (!live || width != frame.width || height != frame.height)) endFront();
        if (program == null) initialize();
        boolean resized = width != frame.width || height != frame.height;
        if (resized) {
            GLES20.glDeleteTextures(textures.length, textures, 0);
            textures = new int[frame.tileCount()];
            bufferDamage = new int[Math.max(1, frame.tileCount()) * 4];
            uploaded = new Bitmap[frame.tileCount()];
            width = frame.width;
            height = frame.height;
            history.clear();
        }
        BitSet changed = new BitSet(textures.length);
        if (resized || frame.baseColor != baseColor) changed.set(0, textures.length);
        else for (int index = 0; index < textures.length; index++) {
            if (frame.tileAt(index) != uploaded[index]) changed.set(index);
        }
        // Only incremental ink is eligible. Page replacement and clears must
        // remain atomic. Switching modes requires one complete back-buffer draw.
        boolean incremental = changed.cardinality() < textures.length && frame.isIncremental(uploadedToken);
        if (front && !incremental) {
            endFront();
            if (program == null) { present(frame, false); return; }
        }
        boolean entering = !front && !invalidateBack && live && incremental && beginFront();
        int age = front ? 1 : entering || invalidateBack ? 0 : surfaceBufferAge();
        BitSet damage = (BitSet)changed.clone();
        if (age <= 0 || age > history.size() + 1) damage.set(0, textures.length);
        else {
            int olderFrames = age - 1;
            for (BitSet previous : history) {
                if (olderFrames-- == 0) break;
                damage.or(previous);
            }
        }
        boolean full = damage.cardinality() == textures.length;
        if (!front && !full && partialUpdateSupported) {
            int rectangles = damageRectangles(damage, frame.columns, width, height, bufferDamage);
            if (!setDamageRegion(display.getNativeHandle(), window.getNativeHandle(), bufferDamage, rectangles)) {
                EGL14.eglGetError();
                partialUpdateSupported = false;
                if (!bufferAgeSupported) {
                    damage.set(0, textures.length);
                    full = true;
                }
            }
        }
        android.os.Trace.beginSection(full ? "NativeInk.drawFull" : "NativeInk.drawDamage");
        try {
            draw(frame, damage, full);
        } finally {
            android.os.Trace.endSection();
        }
        android.os.Trace.beginSection(front ? "NativeInk.frontFlush" : "NativeInk.swap");
        try {
            if (front) {
                // Android refreshes this buffer at scanout. Do not acquire or
                // queue another window buffer between successive tip patches.
                GLES20.glFlush();
            } else if (entering) {
                if (!EGL14.eglSwapBuffers(display, window)
                        || !EGL14.eglQueryContext(display, context, EGL14.EGL_RENDER_BUFFER, bufferAge, 0)
                        || bufferAge[0] != EGL14.EGL_SINGLE_BUFFER) {
                    disableFront = true;
                    EGL14.eglGetError();
                    reset();
                    present(frame, false);
                    return;
                }
                front = true;
            } else if (!swap(frame, changed)) {
                GlUtil.checkEglException("Unable to post ink frame");
                throw new GlUtil.GlException("Unable to post ink frame");
            }
        } finally {
            android.os.Trace.endSection();
        }
        baseColor = frame.baseColor;
        invalidateBack = false;
        if (front) return;
        if (history.size() == DAMAGE_HISTORY) history.removeLast();
        history.addFirst(changed);
    }

    private void draw(NativeInkFrame frame, BitSet damage, boolean full) throws GlUtil.GlException {
        int color = frame.baseColor;
        float alpha = Color.alpha(color) / 255f;
        GLES20.glClearColor(Color.red(color) * alpha / 255, Color.green(color) * alpha / 255,
            Color.blue(color) * alpha / 255, alpha);
        if (full) GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT);
        for (int index = damage.nextSetBit(0); index >= 0; index = damage.nextSetBit(index + 1)) {
            int left = (index % frame.columns) * NativeInkFrame.TILE;
            int top = (index / frame.columns) * NativeInkFrame.TILE;
            int tileWidth = Math.min(NativeInkFrame.TILE, width - left);
            int tileHeight = Math.min(NativeInkFrame.TILE, height - top);
            int bottom = height - top - tileHeight;
            Bitmap tile = frame.tileAt(index);
            if (tile == null) {
                if (textures[index] != 0) {
                    GLES20.glDeleteTextures(1, textures, index);
                    textures[index] = 0;
                    uploaded[index] = null;
                }
                if (!full) {
                    GLES20.glEnable(GLES20.GL_SCISSOR_TEST);
                    GLES20.glScissor(left, bottom, tileWidth, tileHeight);
                    GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT);
                    GLES20.glDisable(GLES20.GL_SCISSOR_TEST);
                }
                continue;
            }
            // Front-buffer pixels outside the last patch are already current.
            // An aged back buffer or skipped baseline still needs the entire tile.
            android.graphics.Rect patch = frame.uploadPatch(index, uploadedToken);
            if (textures[index] == 0) {
                textures[index] = GlUtil.createTexture(tile);
            } else {
                GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, textures[index]);
                if (tile != uploaded[index]) {
                    if (patch == null || patch.width() * patch.height() > tileWidth * tileHeight / 2
                            || !DamageSwapLibrary.AVAILABLE || !uploadPatch(tile,
                                patch.left - left, patch.top - top, patch.width(), patch.height())) {
                        GLUtils.texSubImage2D(GLES20.GL_TEXTURE_2D, 0, 0, 0, tile);
                    }
                }
            }
            uploaded[index] = tile;
            GLES20.glViewport(left, bottom, tileWidth, tileHeight);
            boolean clip = front && !full && patch != null;
            if (clip) {
                GLES20.glEnable(GLES20.GL_SCISSOR_TEST);
                GLES20.glScissor(patch.left, height - patch.bottom, patch.width(), patch.height());
            }
            GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
            if (clip) GLES20.glDisable(GLES20.GL_SCISSOR_TEST);
        }
        GlUtil.checkGlError();
        uploadedToken = frame.token;
    }

    static int damageRectangles(BitSet damage, int columns, int width, int height, int[] rectangles) {
        if (damage.isEmpty()) {
            // A zero-area rectangle sets an empty KHR damage region. A count of
            // zero would tell EGL every pixel in the buffer might be overwritten.
            java.util.Arrays.fill(rectangles, 0, 4, 0);
            return 1;
        }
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

    private static native boolean uploadPatch(Bitmap tile, int x, int y, int width, int height);
    private static native boolean swapBuffersWithDamage(long display, long surface,
        int[] rectangles, int count);
    private static native boolean setDamageRegion(long display, long surface, int[] rectangles, int count);

    private static final class DamageSwapLibrary {
        static final boolean AVAILABLE;
        static {
            boolean loaded = false;
            try {
                System.loadLibrary("ink_egl");
                loaded = true;
            } catch (UnsatisfiedLinkError unavailable) {
                android.util.Log.w("NativeInk", "EGL damage submission unavailable", unavailable);
            }
            AVAILABLE = loaded;
        }
    }

    private int surfaceBufferAge() {
        if (!bufferAgeSupported && !partialUpdateSupported) return 0;
        if (EGL14.eglQuerySurface(display, window, EGL_BUFFER_AGE, bufferAge, 0)) return bufferAge[0];
        EGL14.eglGetError();
        return 0;
    }

    void reset() {
        if (frontSupported) disableFront = true;
        front = frontSupported = invalidateBack = false;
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
        uploadedToken = null;
        uploaded = new Bitmap[0];
        textures = new int[0];
        bufferDamage = new int[0];
        history.clear();
        width = height = 0;
    }

    void release() {
        reset();
        target.release();
    }
}
