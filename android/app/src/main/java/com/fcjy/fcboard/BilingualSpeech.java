package com.fcjy.fcboard;

import android.content.Context;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.k2fsa.sherpa.onnx.OnlineRecognizer;
import com.k2fsa.sherpa.onnx.OnlineRecognizerConfig;
import com.k2fsa.sherpa.onnx.OnlineRecognizerResult;
import com.k2fsa.sherpa.onnx.OnlineStream;
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.UUID;

final class BilingualSpeech {
    static final long PAUSED_IDLE_MS = 5000;
    private final Model model;
    private OnlineStream stream;
    private String session;
    private double elapsed;
    private double segmentStart;
    private int sampleRate;
    private RecordingSpeakerDiarization speakers;

    static final class Model implements AutoCloseable {
        private final Context context;
        private OnlineRecognizer recognizer;
        private boolean closed;
        private int streams;
        private final java.util.concurrent.ScheduledExecutorService idle =
            java.util.concurrent.Executors.newSingleThreadScheduledExecutor();
        private java.util.concurrent.ScheduledFuture<?> eviction;
        private long evictionGeneration;

        synchronized void releaseWhenIdle(long delayMs) {
            if (closed || streams != 0 || recognizer == null) return;
            cancelEviction();
            long generation = evictionGeneration;
            eviction = idle.schedule(() -> {
                synchronized (Model.this) {
                    if (generation == evictionGeneration) releaseIdle();
                }
            }, delayMs, java.util.concurrent.TimeUnit.MILLISECONDS);
        }

        synchronized void releaseIdle() {
            if (closed || streams != 0 || recognizer == null) return;
            cancelEviction();
            recognizer.release();
            recognizer = null;
        }

        private void cancelEviction() {
            evictionGeneration++;
            if (eviction != null) eviction.cancel(false);
            eviction = null;
        }

        Model(Context context) { this.context = context; }

        synchronized OnlineRecognizer prepare() {
            if (closed) throw new IllegalStateException("Speech model closed");
            if (recognizer != null) return recognizer;
            OnlineRecognizerConfig config = new OnlineRecognizerConfig();
            OnlineTransducerModelConfig transducer = config.getModelConfig().getTransducer();
            String dir = "speech/zh-en/";
            String suffix = "-epoch-99-avg-1.onnx";
            transducer.setEncoder(dir + "encoder-epoch-99-avg-1.int8.onnx");
            transducer.setDecoder(dir + "decoder" + suffix);
            transducer.setJoiner(dir + "joiner" + suffix);
            config.setDecodingMethod("modified_beam_search");
            config.setHotwordsScore(4.0f);
            config.getModelConfig().setModelingUnit("cjkchar+bpe");
            config.getModelConfig().setBpeVocab(dir + "bpe.vocab");
            config.getModelConfig().setModelType("zipformer");
            config.getModelConfig().setTokens(dir + "tokens.txt");
            // The recording producer must stay ahead of the serial decoder on
            // larger multi-core boards, including 4 GB Android panels.
            config.getModelConfig().setNumThreads(Runtime.getRuntime().availableProcessors() >= 4 ? 2 : 1);
            recognizer = new OnlineRecognizer(context.getAssets(), config);
            return recognizer;
        }

        @Override public synchronized void close() {
            closed = true;
            idle.shutdownNow();
            if (recognizer != null) {
                recognizer.release();
                recognizer = null;
            }
        }
    }

    BilingualSpeech(Model model) { this.model = model; }

    void prewarm() {
        synchronized (model) {
            model.prepare();
            model.releaseWhenIdle(ModelPool.IDLE_MS);
        }
    }

    JSObject start(boolean separateSpeakers) {
        synchronized (model) {
            if (stream != null) throw new IllegalStateException("Speech session already active");
            model.cancelEviction();
            stream = model.prepare().createStream("嘿小方/HEY XIAO FANG");
            model.streams++;
        }
        elapsed = segmentStart = 0;
        sampleRate = 16000;
        session = UUID.randomUUID().toString();
        if (separateSpeakers) speakers = new RecordingSpeakerDiarization(model.context.getAssets());
        return new JSObject().put("session", session);
    }

    private void requireSession(String id) {
        if (stream == null || !session.equals(id)) throw new IllegalStateException("Speech session ended");
    }

    JSObject push(String id, byte[] data, int rate) {
        requireSession(id);
        if (rate < 8000 || rate > 96000 || data == null || data.length % 2 != 0 || data.length > rate * 4)
            throw new IllegalArgumentException("Invalid audio segment");
        ByteBuffer input = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
        float[] samples = new float[data.length / 2];
        for (int i = 0; i < samples.length; i++) samples[i] = input.getShort() / 32768f;
        sampleRate = rate;
        elapsed += samples.length / (double) rate;
        if (speakers != null) speakers.accept(samples, rate);
        return decode(samples, rate, false);
    }

    private JSObject decode(float[] samples, int rate, boolean flush) {
        double start = segmentStart;
        boolean end;
        OnlineRecognizerResult result;
        synchronized (model) {
            OnlineRecognizer recognizer = model.prepare();
            stream.acceptWaveform(samples, rate);
            if (flush) stream.inputFinished();
            while (recognizer.isReady(stream)) recognizer.decode(stream);
            end = flush || recognizer.isEndpoint(stream);
            result = recognizer.getResult(stream);
            if (end && !flush) {
                recognizer.reset(stream);
                segmentStart = elapsed;
            }
        }
        String text = result.getText().trim();
        JSObject line = new JSObject().put("time", start).put("text", text);
        // Speaker inference may take longer, especially on the last utterance. The shared recognizer remains available.
        JSArray lines = end && speakers != null ? speakers.finish(result, text, start) : new JSArray();
        if (end && speakers == null && !text.isEmpty()) lines.put(line);
        return new JSObject().put("lines", lines).put("activity", !text.isEmpty())
            .put("interim", end || text.isEmpty() ? org.json.JSONObject.NULL : line);
    }

    JSObject stop(String id) { return stop(id, false); }

    JSObject stop(String id, boolean pause) {
        requireSession(id);
        try { return decode(new float[sampleRate], sampleRate, true); }
        finally { release(pause ? PAUSED_IDLE_MS : ModelPool.IDLE_MS); }
    }

    void discard(String id) {
        requireSession(id);
        release(PAUSED_IDLE_MS);
    }

    void release() {
        release(ModelPool.IDLE_MS);
    }

    private void release(long delayMs) {
        synchronized (model) {
            if (stream != null) {
                stream.release();
                model.streams--;
                model.releaseWhenIdle(delayMs);
            }
            stream = null;
            session = null;
        }
        if (speakers != null) { speakers.close(); speakers = null; }
    }
}
