package com.fcjy.fcboard;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.os.Process;
import android.os.SystemClock;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.function.Consumer;

/** One microphone feeds both the AAC track and live transcription. */
final class RecordingAudio implements AutoCloseable {
    static final int RATE = 16000;
    private final AudioRecord microphone;
    private android.media.audiofx.AcousticEchoCanceler echoCanceler;
    final long startedAt;
    private final Thread worker;
    private volatile boolean paused;
    private volatile boolean closed;
    private volatile Throwable failure;

    RecordingAudio(Context context, int source, File file, Consumer<byte[]> audio, Consumer<Throwable> error) throws IOException {
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED)
            throw new SecurityException("Microphone permission is required to record");
        int buffer = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        if (buffer <= 0) throw new IOException("Unsupported microphone format");
        microphone = new AudioRecord(source, RATE,
            AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(buffer, 6400));
        if (source == android.media.MediaRecorder.AudioSource.VOICE_COMMUNICATION) {
            try {
                if (android.media.audiofx.AcousticEchoCanceler.isAvailable()) {
                    echoCanceler = android.media.audiofx.AcousticEchoCanceler.create(microphone.getAudioSessionId());
                    if (echoCanceler != null && !echoCanceler.getEnabled()) echoCanceler.setEnabled(true);
                }
            } catch (RuntimeException unavailable) {
                android.util.Log.w("DuplexSpeech", "Device echo cancellation unavailable", unavailable);
            }
        }
        try {
            microphone.startRecording();
            if (microphone.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING)
                throw new IOException("Microphone did not start");
            startedAt = SystemClock.elapsedRealtime();
        } catch (IOException | RuntimeException failure) {
            if (echoCanceler != null) echoCanceler.release();
            microphone.release();
            throw failure;
        }
        worker = new Thread(() -> {
            try { Process.setThreadPriority(Process.THREAD_PRIORITY_DEFAULT); }
            catch (SecurityException ignored) { }
            try { if (file == null) listen(audio); else encode(file, audio); }
            catch (IOException | RuntimeException failure) {
                this.failure = failure;
                if (!closed) error.accept(failure);
            }
        }, "recording-audio");
        worker.start();
    }

    void pause(boolean value) { paused = value; }

    /** Native voice input uses the same recognition source without creating a recording. */
    private void listen(Consumer<byte[]> audio) throws IOException {
        byte[] pcm = new byte[640];
        while (!closed) {
            int bytes = microphone.read(pcm, 0, pcm.length);
            if (bytes < 0 && !closed) throw new IOException("Microphone read failed: " + bytes);
            if (bytes > 0 && !closed) audio.accept(java.util.Arrays.copyOf(pcm, bytes));
        }
    }

    private void encode(File file, Consumer<byte[]> audio) throws IOException {
        MediaCodec codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC);
        try {
            MediaFormat format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, RATE, 1);
            format.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC);
            format.setInteger(MediaFormat.KEY_BIT_RATE, 64000);
            format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 3200);
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            codec.start();
            MediaMuxer mux = new MediaMuxer(file.getPath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            int track = -1;
            try {
                byte[] pcm = new byte[3200];
                MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
                long samples = 0;
                boolean sentEnd = false;
                int pending = 0;
                long inputDeadline = 0;
                long endDeadline = 0;
                while (true) {
                    if (!sentEnd) {
                        if (!closed && pending == 0) {
                            int bytes = microphone.read(pcm, 0, pcm.length);
                            if (bytes < 0 && !closed) throw new IOException("Microphone read failed: " + bytes);
                            if (bytes > 0) {
                                audio.accept(java.util.Arrays.copyOf(pcm, bytes));
                                if (!paused) pending = bytes;
                            }
                        }
                        if (closed || pending > 0) {
                            int input = codec.dequeueInputBuffer(10000);
                            if (input < 0) {
                                if (inputDeadline == 0) inputDeadline = SystemClock.elapsedRealtime() + 3000;
                                if (SystemClock.elapsedRealtime() >= inputDeadline)
                                    throw new IOException("Audio encoder did not accept samples");
                            } else {
                                inputDeadline = 0;
                                ByteBuffer buffer = codec.getInputBuffer(input);
                                buffer.clear();
                                buffer.put(pcm, 0, pending);
                                codec.queueInputBuffer(input, 0, pending, samples * 1000000 / RATE,
                                    closed ? MediaCodec.BUFFER_FLAG_END_OF_STREAM : 0);
                                samples += pending / 2;
                                pending = 0;
                                if (closed) {
                                    sentEnd = true;
                                    endDeadline = SystemClock.elapsedRealtime() + 3000;
                                }
                            }
                        }
                    }
                    int output;
                    while ((output = codec.dequeueOutputBuffer(info, sentEnd ? 10000 : 0)) != MediaCodec.INFO_TRY_AGAIN_LATER) {
                        if (output == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                            track = mux.addTrack(codec.getOutputFormat());
                            mux.start();
                        } else if (output >= 0) {
                            if (info.size > 0 && (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0)
                                mux.writeSampleData(track, codec.getOutputBuffer(output), info);
                            codec.releaseOutputBuffer(output, false);
                            if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) return;
                        }
                    }
                    if (sentEnd && SystemClock.elapsedRealtime() >= endDeadline)
                        throw new IOException("Audio encoder did not finish");
                }
            } finally {
                try { if (track >= 0) mux.stop(); } finally { mux.release(); }
            }
        } finally { codec.release(); }
    }

    @Override public void close() {
        if (closed) return;
        closed = true;
        try { microphone.stop(); }
        finally {
            try { worker.join(5000); }
            catch (InterruptedException error) { Thread.currentThread().interrupt(); }
            if (echoCanceler != null) echoCanceler.release();
            microphone.release();
        }
    }

    void check() throws IOException {
        if (failure != null) throw new IOException("Audio recording failed", failure);
        if (worker.isAlive()) throw new IOException("Audio recording did not finish");
    }
}
