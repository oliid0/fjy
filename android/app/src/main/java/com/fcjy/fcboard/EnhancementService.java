package com.fcjy.fcboard;

import android.app.Service;
import android.content.Intent;
import android.content.res.AssetManager;
import android.os.IBinder;
import android.os.ParcelFileDescriptor;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.util.HashMap;

public final class EnhancementService extends Service {
    // 384 kHz, 512 samples at 48 kHz, eight 16-bit channels.
    static final int BLOCK_BYTES = 4096 * 8 * 2;
    private final HashMap<String, Engine> sessions = new HashMap<>();
    private final class Engine extends IEnhancement.Stub {
        private long handle;
        private ByteBuffer dry, ahead;
        private boolean closed;
        public synchronized void load(ParcelFileDescriptor file) {
            try (ParcelFileDescriptor descriptor = file) {
                // A read/write descriptor is required for a READ_WRITE mapping.
                try (java.io.RandomAccessFile shared = new java.io.RandomAccessFile("/proc/self/fd/" + descriptor.getFd(), "rw")) {
                    if (closed || handle != 0 || shared.length() != 2 * BLOCK_BYTES) throw new IllegalStateException("Invalid PCM session");
                    dry = shared.getChannel().map(FileChannel.MapMode.READ_WRITE, 0, BLOCK_BYTES);
                    ahead = shared.getChannel().map(FileChannel.MapMode.READ_ONLY, BLOCK_BYTES, BLOCK_BYTES);
                    handle = Native.load(getAssets());
                    if (handle == 0) throw new IllegalStateException("FastEnhancer unavailable");
                }
            } catch (Exception | LinkageError error) { throw new IllegalStateException(error.toString()); }
        }
        public synchronized int process(int frames, int phase, int nextFrames, int nextPhase,
                int nextCapacity, int channels, int rate, int level, boolean reset) {
            if (closed || handle == 0 || channels < 1 || channels > 8 || frames < 0 || frames > 4096 ||
                nextFrames < 0 || nextFrames > nextCapacity || nextCapacity > 4096 ||
                nextCapacity <= 0 || level < 0 || level > 3 || rate < 4000 || rate > 384000) return -1;
            return Native.process(handle, dry, 0, frames, phase, ahead, nextFrames, nextPhase,
                nextCapacity, channels, rate, level, reset);
        }
        synchronized void close() {
            closed = true;
            if (handle != 0) Native.release(handle);
            handle = 0;
            dry = ahead = null;
        }
    }
    @Override public IBinder onBind(Intent intent) {
        Engine engine = new Engine();
        sessions.put(intent.getDataString(), engine);
        return engine;
    }
    @Override public boolean onUnbind(Intent intent) {
        Engine engine = sessions.remove(intent.getDataString());
        if (engine != null) engine.close();
        return false;
    }
    private static final class Native {
        static { System.loadLibrary("voice_enhancement"); }
        static native long load(AssetManager assets);
        static native int process(long handle, ByteBuffer dry, int offset, int frames, int phase,
            ByteBuffer next, int nextFrames, int nextPhase, int nextCapacity, int channels, int rate,
            int level, boolean reset);
        static native void release(long handle);
    }
}
