package com.fcjy.fcboard;

import android.media.AudioFormat;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.os.SystemClock;
import androidx.media3.common.audio.AudioProcessingPipeline;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.audio.ChannelMixingAudioProcessor;
import androidx.media3.common.audio.ChannelMixingMatrix;
import androidx.media3.common.audio.SonicAudioProcessor;
import androidx.media3.common.audio.ToInt16PcmAudioProcessor;
import androidx.media3.common.util.UnstableApi;
import com.google.common.collect.ImmutableList;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;

/** Pull fixed-size mono PCM blocks from a local recording without decoding its video. */
@androidx.annotation.OptIn(markerClass = UnstableApi.class)
final class RecordingAudioDecoder implements AutoCloseable {
    static final int RATE = 16000;
    static final int BLOCK_BYTES = RATE; // Half a second of 16-bit mono samples.
    private final MediaExtractor extractor = new MediaExtractor();
    private final MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
    private MediaCodec codec;
    private AudioProcessingPipeline pipeline;
    private AudioProcessor.AudioFormat outputFormat;
    private ByteBuffer decoded = AudioProcessor.EMPTY_BUFFER;
    private long firstTimeUs = -1;
    private int outputIndex = -1;
    private boolean inputEnded;
    private boolean outputEnded;

    RecordingAudioDecoder(File file) throws IOException {
        try {
            extractor.setDataSource(file.getPath());
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                MediaFormat format = extractor.getTrackFormat(i);
                String mime = format.getString(MediaFormat.KEY_MIME);
                if (mime == null || !mime.startsWith("audio/")) continue;
                extractor.selectTrack(i);
                codec = MediaCodec.createDecoderByType(mime);
                codec.configure(format, null, null, 0);
                codec.start();
                return;
            }
            throw new IOException("Recording has no audio track");
        } catch (IOException | RuntimeException failure) {
            close();
            throw failure;
        }
    }

    double startSeconds() { return Math.max(0, firstTimeUs) / 1_000_000.0; }

    /** A return value of zero indicates that the codec and resampler are drained. */
    int read(byte[] pcm) throws IOException {
        int written = 0;
        long deadline = SystemClock.elapsedRealtime() + 5000;
        while (written < pcm.length) {
            ByteBuffer ready = pipeline == null ? decoded : pipeline.getOutput();
            int count = Math.min(ready.remaining(), pcm.length - written);
            if (count > 0) {
                ready.get(pcm, written, count);
                written += count;
                deadline = SystemClock.elapsedRealtime() + 5000;
                continue;
            }
            if (outputIndex >= 0) {
                if (decoded.hasRemaining()) {
                    pipeline.queueInput(decoded);
                } else {
                    codec.releaseOutputBuffer(outputIndex, false);
                    outputIndex = -1;
                    if (outputEnded && pipeline != null) pipeline.queueEndOfStream();
                }
            } else if (outputEnded) {
                if (pipeline == null || pipeline.isEnded()) break;
            } else if (decodeNextBuffer()) {
                deadline = SystemClock.elapsedRealtime() + 5000;
            }
            if (SystemClock.elapsedRealtime() >= deadline) throw new IOException("Recording audio decoder stopped responding");
        }
        return written;
    }

    private boolean decodeNextBuffer() throws IOException {
        boolean fed = false;
        if (!inputEnded) {
            int slot = codec.dequeueInputBuffer(0);
            if (slot >= 0) {
                ByteBuffer buffer = codec.getInputBuffer(slot);
                buffer.clear();
                int size = extractor.readSampleData(buffer, 0);
                if (size < 0) {
                    codec.queueInputBuffer(slot, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                    inputEnded = true;
                } else {
                    codec.queueInputBuffer(slot, 0, size, extractor.getSampleTime(), 0);
                    extractor.advance();
                }
                fed = true;
            }
        }
        int slot = codec.dequeueOutputBuffer(info, 10_000);
        if (slot == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
            configure(codec.getOutputFormat());
            return true;
        }
        if (slot < 0) return fed;
        outputIndex = slot;
        outputEnded = (info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
        decoded = AudioProcessor.EMPTY_BUFFER;
        if (info.size > 0 && (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
            if (outputFormat == null) configure(codec.getOutputFormat(slot));
            if (firstTimeUs < 0) firstTimeUs = Math.max(0, info.presentationTimeUs);
            decoded = codec.getOutputBuffer(slot).order(ByteOrder.nativeOrder());
            decoded.clear();
            decoded.position(info.offset);
            decoded.limit(info.offset + info.size);
        }
        return true;
    }

    private void configure(MediaFormat decodedFormat) throws IOException {
        int rate = decodedFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE);
        int channels = decodedFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
        int pcm = decodedFormat.containsKey(MediaFormat.KEY_PCM_ENCODING)
            ? decodedFormat.getInteger(MediaFormat.KEY_PCM_ENCODING) : AudioFormat.ENCODING_PCM_16BIT;
        if (rate < 8000 || rate > 192000 || channels < 1 || channels > 32) {
            throw new IOException("Unsupported recording audio format");
        }
        AudioProcessor.AudioFormat format = new AudioProcessor.AudioFormat(rate, channels, pcm);
        if (outputFormat != null) {
            if (outputFormat.equals(format)) return;
            throw new IOException("Recording audio format changed while decoding");
        }
        outputFormat = format;
        if (rate == RATE && channels == 1 && pcm == AudioFormat.ENCODING_PCM_16BIT) return;
        ChannelMixingAudioProcessor mixer = new ChannelMixingAudioProcessor();
        float[] coefficients = new float[channels];
        Arrays.fill(coefficients, 1f / channels);
        mixer.putChannelMixingMatrix(new ChannelMixingMatrix(channels, 1, coefficients));
        SonicAudioProcessor resampler = new SonicAudioProcessor();
        resampler.setOutputSampleRateHz(RATE);
        pipeline = new AudioProcessingPipeline(ImmutableList.of(new ToInt16PcmAudioProcessor(), mixer, resampler));
        try {
            pipeline.configure(format);
            pipeline.flush(AudioProcessor.StreamMetadata.DEFAULT);
        } catch (AudioProcessor.UnhandledAudioFormatException failure) {
            throw new IOException("Unable to convert the recording audio to mono PCM", failure);
        }
    }

    @Override public void close() {
        try { if (codec != null) codec.release(); }
        finally {
            try { extractor.release(); }
            finally { if (pipeline != null) pipeline.reset(); }
        }
    }
}
