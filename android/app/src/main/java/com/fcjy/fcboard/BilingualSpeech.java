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
    private final Model model;
    private OnlineStream stream;
    private String session;
    private double elapsed;
    private double segmentStart;
    private int sampleRate;

    static final class Model implements AutoCloseable {
        private final Context context;
        private OnlineRecognizer recognizer;
        private boolean closed;
        private int streams;
        private final java.util.concurrent.ScheduledExecutorService idle =
            java.util.concurrent.Executors.newSingleThreadScheduledExecutor();
        private java.util.concurrent.ScheduledFuture<?> eviction;

        synchronized void releaseWhenIdle() {
            if (closed || streams != 0 || recognizer == null) return;
            if (eviction != null) eviction.cancel(false);
            eviction = idle.schedule(() -> {
                synchronized (Model.this) {
                    if (!closed && streams == 0 && recognizer != null) {
                        recognizer.release();
                        recognizer = null;
                    }
                }
            }, ModelPool.IDLE_MS, java.util.concurrent.TimeUnit.MILLISECONDS);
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
            config.getModelConfig().setNumThreads(FcboardApplication.constrainedDevice(context) ? 1 : 2);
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
            model.releaseWhenIdle();
        }
    }

    JSObject start() {
        synchronized (model) {
            if (stream != null) throw new IllegalStateException("Speech session already active");
            if (model.eviction != null) model.eviction.cancel(false);
            stream = model.prepare().createStream("嘿小方/HEY XIAO FANG/HEY WHITEBOARD/OPEN APP");
            model.streams++;
        }
        elapsed = segmentStart = 0;
        sampleRate = 16000;
        session = UUID.randomUUID().toString();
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
        synchronized (model) {
            stream.acceptWaveform(samples, rate);
            return decode(model.prepare(), false);
        }
    }

    private JSObject decode(OnlineRecognizer recognizer, boolean flush) {
        while (recognizer.isReady(stream)) recognizer.decode(stream);
        boolean end = flush || recognizer.isEndpoint(stream);
        OnlineRecognizerResult result = recognizer.getResult(stream);
        String text = result.getText().trim();
        JSArray lines = new JSArray();
        JSObject line = new JSObject().put("time", segmentStart).put("text", text);
        if (end && !text.isEmpty()) lines.put(line);
        if (end && !flush) {
            recognizer.reset(stream);
            segmentStart = elapsed;
        }
        return new JSObject().put("lines", lines).put("activity", !text.isEmpty())
            .put("interim", end || text.isEmpty() ? org.json.JSONObject.NULL : line);
    }

    JSObject stop(String id) {
        requireSession(id);
        synchronized (model) {
            try {
                stream.acceptWaveform(new float[sampleRate], sampleRate);
                stream.inputFinished();
                return decode(model.prepare(), true);
            } finally { release(); }
        }
    }

    void release() {
        synchronized (model) {
            if (stream != null) {
                stream.release();
                model.streams--;
                model.releaseWhenIdle();
            }
            stream = null;
            session = null;
        }
    }
}
