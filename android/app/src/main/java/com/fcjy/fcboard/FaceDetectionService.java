package com.fcjy.fcboard;

import android.app.Service;
import android.content.Intent;
import android.graphics.Rect;
import android.os.IBinder;
import android.os.ParcelFileDescriptor;
import com.google.android.gms.tasks.Tasks;
import com.google.mlkit.common.MlKit;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.face.Face;
import com.google.mlkit.vision.face.FaceDetection;
import com.google.mlkit.vision.face.FaceDetector;
import com.google.mlkit.vision.face.FaceDetectorOptions;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.util.List;

public final class FaceDetectionService extends Service {
    private static boolean initialized;
    private FaceDetector detector;
    private ByteBuffer pixels;
    private long inode;
    private final IFaceDetector.Stub endpoint = new IFaceDetector.Stub() {
        public synchronized int[] detect(ParcelFileDescriptor file, int width, int height, int rotation) {
            try (ParcelFileDescriptor.AutoCloseInputStream input = new ParcelFileDescriptor.AutoCloseInputStream(file)) {
                if (detector == null) detector = FaceDetection.getClient(new FaceDetectorOptions.Builder()
                    .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_FAST).enableTracking().build());
                long source = android.system.Os.fstat(file.getFileDescriptor()).st_ino;
                long size = (long)width * height * 3 / 2;
                if (pixels == null || inode != source || pixels.capacity() != size) {
                    pixels = input.getChannel().map(FileChannel.MapMode.READ_ONLY, 0, size);
                    inode = source;
                }
                ByteBuffer data = pixels.duplicate();
                List<Face> faces = Tasks.await(detector.process(InputImage.fromByteBuffer(data, width, height,
                    rotation, InputImage.IMAGE_FORMAT_NV21)));
                int[] result = new int[5 * faces.size()];
                int i = 0;
                for (Face face : faces) {
                    Rect box = face.getBoundingBox();
                    result[i++] = box.left; result[i++] = box.top; result[i++] = box.right; result[i++] = box.bottom;
                    result[i++] = face.getTrackingId() == null ? -1 : face.getTrackingId();
                }
                return result;
            } catch (Exception error) { throw new IllegalStateException(error.toString()); }
        }
    };
    @Override public IBinder onBind(Intent intent) {
        if (!initialized) { MlKit.initialize(this); initialized = true; }
        return endpoint;
    }
    @Override public void onDestroy() {
        synchronized (endpoint) { if (detector != null) detector.close(); }
        super.onDestroy();
    }
}
