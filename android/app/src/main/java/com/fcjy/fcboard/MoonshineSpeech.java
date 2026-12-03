package com.fcjy.fcboard;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import ai.moonshine.voice.JNI;
import ai.moonshine.voice.Transcriber;
import ai.moonshine.voice.TranscriberOption;
import ai.moonshine.voice.TranscriptEvent;
import ai.moonshine.voice.TranscriptLine;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Collections;
import java.util.UUID;

final class MoonshineSpeech {
    private final android.content.Context context;

    private boolean english;
    MoonshineSpeech(android.content.Context context) {
        this.context = context;
    }
    private Transcriber transcriber;
    private int stream = -1;
    private String session;
    private JSArray completed = new JSArray();
    private JSObject interim;
    private boolean speechActive;
    private Throwable transcriptError;
    private static final String[] FILES = {
        "adapter.ort", "cross_kv.ort", "decoder_kv.ort", "encoder.ort",
        "frontend.model.ort", "frontend.weights.ort", "streaming_config.json", "tokenizer.bin"
    };
    private static final long[] SIZES = {1318472, 1288120, 19717336, 7772792, 27608, 2090728, 509, 74587};

    private static final long[] ENGLISH_SIZES = {1319664, 1287544, 32583720, 7675440, 23344, 2093464, 509, 249974};

    static synchronized File modelDirectory(android.content.Context context, boolean english) throws Exception {
        String language = english ? "en" : "zh";
        long[] sizes = english ? ENGLISH_SIZES : SIZES;
        File directory = new File(context.getFilesDir(), english ? "moonshine-tiny-en-26-08-21" : "moonshine-tiny-zh-26-08-24");
        if (!directory.isDirectory() && !directory.mkdirs()) {
            throw new IllegalStateException("Unable to prepare the offline speech model directory");
        }
        for (int index = 0; index < FILES.length; index++) {
            String name = FILES[index];
            File target = new File(directory, name);
            if (target.isFile() && target.length() == sizes[index]) { continue; }
            File pending = new File(directory, name + ".pending");
            try (InputStream input = context.getAssets().open("speech/" + language + "/" + name);
                 FileOutputStream output = new FileOutputStream(pending)) {
                byte[] buffer = new byte[65536];
                int size;
                while ((size = input.read(buffer)) != -1) { output.write(buffer, 0, size); }
                output.getFD().sync();
            }
            if (pending.length() != sizes[index] || !pending.renameTo(target)) {
                throw new IllegalStateException("The offline model is incomplete; check the installed package and free storage");
            }
        }
        return directory;
    }

    JSObject start() throws Exception {
        if (session != null) throw new IllegalStateException("A speech task is already running");
        try {
            prepareModel();
            stream = transcriber.createStream();
            transcriber.startStream(stream);
            session = UUID.randomUUID().toString();
            return new JSObject().put("session", session);
        } catch (Exception | LinkageError error) {
            release();
            throw error;
        }
    }

    JSObject push(String id, byte[] data, int rate) {
        requireSession(id);
        if (rate < 8000 || rate > 96000 || data == null || data.length % 2 != 0 || data.length > rate * 4)
            throw new IllegalArgumentException("Invalid audio segment");
        ByteBuffer input = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
        float[] samples = new float[data.length / 2];
        for (int i = 0; i < samples.length; i++) samples[i] = input.getShort() / 32768f;
        transcriber.addAudioToStream(stream, samples, rate);
        return drain();
    }

    JSObject stop(String id) {
        requireSession(id);
        try {
            transcriber.stopStream(stream);
            return drain();
        } finally { releaseSession(); }
    }

    private void requireSession(String id) {
        if (session == null || !session.equals(id)) {
            throw new IllegalStateException("The speech task ended; start a new session");
        }
    }
    private JSObject drain() {
        if (transcriptError != null) throw new IllegalStateException("Transcription failed", transcriptError);
        JSObject result = new JSObject(); result.put("lines", completed);
        result.put("activity", speechActive);
        result.put("interim", interim == null ? org.json.JSONObject.NULL : interim);
        completed = new JSArray(); return result;
    }
    void prepareModel() throws Exception {
        boolean requested = "en".equals(context.getResources().getConfiguration().getLocales().get(0).getLanguage());
        if (session == null && english != requested) {
            release();
            english = requested;
        }
        if (transcriber != null && transcriber.isLoaded()) { return; }
        Transcriber model = new Transcriber(Collections.singletonList(
            new TranscriberOption("max_tokens_per_second", "13.0")));
        try {
            model.loadFromFiles(modelDirectory(context, english).getAbsolutePath(), JNI.MOONSHINE_MODEL_ARCH_TINY_STREAMING);
            model.setUpdateInterval(0.5);
            model.addListener(event -> {
                TranscriptLine pending = null;
                if (event instanceof TranscriptEvent.LineStarted) pending = ((TranscriptEvent.LineStarted)event).line;
                else if (event instanceof TranscriptEvent.LineUpdated) pending = ((TranscriptEvent.LineUpdated)event).line;
                else if (event instanceof TranscriptEvent.LineTextChanged) pending = ((TranscriptEvent.LineTextChanged)event).line;
                else if (event instanceof TranscriptEvent.Error) transcriptError = ((TranscriptEvent.Error)event).cause;
                if (pending != null) {
                    speechActive = true;
                    if (pending.text != null && !pending.text.trim().isEmpty()) interim = new JSObject().put("time", Math.max(0, pending.startTime)).put("text", pending.text.trim());
                }
                if (event instanceof TranscriptEvent.LineCompleted) {
                    speechActive = false; interim = null;
                    TranscriptLine line = ((TranscriptEvent.LineCompleted) event).line;
                    if (line.text != null && !line.text.trim().isEmpty()) {
                        JSObject value = new JSObject();
                        value.put("time", Math.max(0, line.startTime));
                        value.put("text", line.text.trim());
                        completed.put(value);
                    }
                }
            });
            transcriber = model;
        } catch (Exception | LinkageError error) { model.close(); throw error; }
    }
    private void releaseSession() {
        if (transcriber != null && stream >= 0) { transcriber.freeStream(stream); }
        stream = -1;
        session = null;
        completed = new JSArray();
        interim = null; speechActive = false; transcriptError = null;
    }
    void release() {
        releaseSession();
        if (transcriber != null) { transcriber.close(); transcriber = null; }
        session = null; completed = new JSArray();
    }
}
