package com.fcjy.fcboard;

import android.content.Context;
import android.os.ParcelFileDescriptor;
import androidx.camera.core.ImageProxy;
import java.io.File;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;

/** One CameraX analysis frame is outstanding at a time. The preview keeps the original frame for capture. */
final class FaceFrames implements AutoCloseable {
    private final Context context;
    private WorkerBinding binding;
    private RandomAccessFile file;
    private ByteBuffer pixels;
    FaceFrames(Context context) { this.context = context; }

    int[] detect(ImageProxy frame) throws Exception {
        int width = frame.getWidth(), height = frame.getHeight();
        int size = width * height * 3 / 2;
        if (binding == null) binding = new WorkerBinding(context, FaceDetectionService.class);
        if (file == null) {
            File path = File.createTempFile("fcboard-camera-", ".yuv", context.getCacheDir());
            try { file = new RandomAccessFile(path, "rw"); }
            finally { path.delete(); }
        }
        if (pixels == null || pixels.capacity() != size) {
            file.setLength(size);
            pixels = file.getChannel().map(FileChannel.MapMode.READ_WRITE, 0, size);
        }
        ImageProxy.PlaneProxy[] planes = frame.getPlanes();
        for (int p = 0; p < 3; p++) {
            ImageProxy.PlaneProxy plane = planes[p];
            ByteBuffer src = plane.getBuffer().duplicate();
            int base = src.position();
            int rows = p == 0 ? height : height / 2, cols = p == 0 ? width : width / 2;
            for (int y = 0; y < rows; y++) {
                int row = base + y * plane.getRowStride();
                if (p == 0 && plane.getPixelStride() == 1) {
                    src.limit(row + cols).position(row);
                    pixels.position(y * width);
                    pixels.put(src);
                    src.limit(src.capacity());
                } else {
                    int dest = p == 0 ? y * width : (height + y) * width + (p == 1 ? 1 : 0);
                    for (int x = 0; x < cols; x++)
                        pixels.put(dest + x * (p == 0 ? 1 : 2), src.get(row + x * plane.getPixelStride()));
                }
            }
        }
        try (ParcelFileDescriptor fd = ParcelFileDescriptor.dup(file.getFD())) {
            return IFaceDetector.Stub.asInterface(binding.await()).detect(fd, width, height,
                frame.getImageInfo().getRotationDegrees());
        }
    }
    public void close() {
        if (binding != null) binding.close();
        if (file != null) try { file.close(); } catch (java.io.IOException ignored) { }
        pixels = null;
    }
}
