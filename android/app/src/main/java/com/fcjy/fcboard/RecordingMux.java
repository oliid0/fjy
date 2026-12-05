package com.fcjy.fcboard;

import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;

/** Join compressed tracks with bounded scratch space, without decoding either stream. */
final class RecordingMux {
    static void join(File picture, File sound, File output, long audioOffsetUs) throws IOException {
        MediaExtractor video = new MediaExtractor();
        MediaExtractor audio = new MediaExtractor();
        try {
            MediaFormat videoFormat = select(video, picture, "video/");
            MediaFormat audioFormat = select(audio, sound, "audio/");
            MediaMuxer result = new MediaMuxer(output.getPath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            try {
                if (videoFormat.containsKey(MediaFormat.KEY_ROTATION))
                    result.setOrientationHint(videoFormat.getInteger(MediaFormat.KEY_ROTATION));
                int v = result.addTrack(videoFormat);
                int a = result.addTrack(audioFormat);
                result.start();
                MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
                ByteBuffer sample = ByteBuffer.allocateDirect(2 * 1024 * 1024);
                while (video.getSampleTime() >= 0 || audio.getSampleTime() >= 0) {
                    long vt = video.getSampleTime();
                    long at = audio.getSampleTime();
                    boolean pictureNext = vt >= 0 && (at < 0 || vt <= at + audioOffsetUs);
                    MediaExtractor source = pictureNext ? video : audio;
                    sample.clear();
                    int size = source.readSampleData(sample, 0);
                    if (size < 0 || size > sample.capacity()) throw new IOException("Invalid recording sample");
                    info.set(0, size, pictureNext ? vt : at + audioOffsetUs,
                        (source.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) != 0 ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0);
                    result.writeSampleData(pictureNext ? v : a, sample, info);
                    source.advance();
                }
                result.stop();
            } finally { result.release(); }
        } finally {
            video.release();
            audio.release();
        }
    }

    private static MediaFormat select(MediaExtractor extractor, File source, String prefix) throws IOException {
        extractor.setDataSource(source.getPath());
        for (int index = 0; index < extractor.getTrackCount(); index++) {
            MediaFormat format = extractor.getTrackFormat(index);
            String mime = format.getString(MediaFormat.KEY_MIME);
            if (mime != null && mime.startsWith(prefix)) {
                extractor.selectTrack(index);
                return format;
            }
        }
        throw new IOException("Missing " + prefix + " recording track");
    }
}
