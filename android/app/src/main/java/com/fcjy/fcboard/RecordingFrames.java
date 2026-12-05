package com.fcjy.fcboard;

import android.graphics.Bitmap;
import android.media.MediaMetadataRetriever;
import android.os.Build;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;

final class RecordingFrames {
    static String jpeg(File file, long timeMs, int maxSide) throws IOException {
        MediaMetadataRetriever video = new MediaMetadataRetriever();
        Bitmap frame = null;
        try {
            video.setDataSource(file.getPath());
            int width = Integer.parseInt(video.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
            int height = Integer.parseInt(video.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
            String rotation = video.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION);
            if (rotation != null && Integer.parseInt(rotation) % 180 != 0) { int swap = width; width = height; height = swap; }
            double scale = Math.min(1, (double) maxSide / Math.max(width, height));
            int w = Math.max(1, (int) (width * scale));
            int h = Math.max(1, (int) (height * scale));
            int seek = timeMs == 0 ? MediaMetadataRetriever.OPTION_CLOSEST_SYNC : MediaMetadataRetriever.OPTION_CLOSEST;
            if (Build.VERSION.SDK_INT >= 27) {
                frame = video.getScaledFrameAtTime(timeMs * 1000, seek, w, h);
            } else {
                frame = video.getFrameAtTime(timeMs * 1000, seek);
                if (frame != null && Math.max(frame.getWidth(), frame.getHeight()) > maxSide) {
                    Bitmap scaled = Bitmap.createScaledBitmap(frame, w, h, true);
                    if (scaled != frame) frame.recycle();
                    frame = scaled;
                }
            }
            if (frame == null) throw new IOException("Video frame unavailable");
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            if (!frame.compress(Bitmap.CompressFormat.JPEG, 74, output)) throw new IOException("Unable to encode video frame");
            return "data:image/jpeg;base64," + Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP);
        } finally {
            if (frame != null) frame.recycle();
            video.release();
        }
    }
}
