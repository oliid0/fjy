package com.fcjy.fcboard;

import android.content.res.AssetManager;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.k2fsa.sherpa.onnx.OfflineSpeakerDiarization;
import com.k2fsa.sherpa.onnx.OfflineSpeakerDiarizationConfig;
import com.k2fsa.sherpa.onnx.OfflineSpeakerDiarizationSegment;
import com.k2fsa.sherpa.onnx.OnlineRecognizerResult;
import com.k2fsa.sherpa.onnx.OnlineStream;
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractor;
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractorConfig;
import java.io.IOException;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.Map;

/** Keeps one recognizer utterance and labels it using the recording's own audio. */
final class RecordingSpeakerDiarization implements AutoCloseable {
    private static final int RATE = 16000;
    private static final int MIN_VOICE = RATE;
    private static final String EMBEDDINGS = "speech/speakers/campplus_zh_en_int8.onnx";
    private static final String SEGMENTATION = "speech/speakers/segmentation.int8.onnx";
    // Zipformer's last endpoint rule closes a stream segment at 20 seconds.
    private final float[] audio = new float[22 * RATE];
    private final AssetManager assets;
    private int length;
    private boolean unsupportedAudio;
    private boolean unavailable;
    private SpeakerEmbeddingExtractor extractor;
    private OfflineSpeakerDiarization diarizer;

    RecordingSpeakerDiarization(AssetManager assets) { this.assets = assets; }

    void accept(float[] samples, int rate) {
        if (unavailable) return;
        if (rate != RATE || samples.length > audio.length - length) {
            unsupportedAudio = true;
            return;
        }
        System.arraycopy(samples, 0, audio, length, samples.length);
        length += samples.length;
    }

    JSArray finish(OnlineRecognizerResult result, String text, double start) {
        JSArray lines = new JSArray();
        try {
            if (text.isEmpty()) return lines;
            if (!unavailable && !unsupportedAudio && length >= MIN_VOICE &&
                appendSpeakerLines(lines, result, text, start)) return lines;
        } catch (IOException | RuntimeException | LinkageError failure) {
            unavailable = true;
            close();
            Log.w("RecordingSpeech", "Offline speaker separation unavailable", failure);
        } finally {
            length = 0;
            unsupportedAudio = false;
        }
        JSArray plain = new JSArray();
        plain.put(line(start, text, null));
        return plain;
    }

    private boolean appendSpeakerLines(JSArray lines, OnlineRecognizerResult result, String text, double start) throws IOException {
        float[] times = result.getTimestamps();
        if (times.length == 0) return false;
        int first = sample(times[0] - .15f);
        int last = sample(times[times.length - 1] + .30f);
        if (last - first < MIN_VOICE) return false;
        if (last - first < 2 * MIN_VOICE) {
            // There is not enough audio for two distinct speaker embeddings.
            lines.put(line(start, text, embedding(first, last)));
            return true;
        }
        int[] offsets = tokenOffsets(text, result.getTokens(), times.length);
        OfflineSpeakerDiarizationSegment[] turns = diarizer().process(Arrays.copyOf(audio, length));
        if (turns.length == 0) return false;
        Arrays.sort(turns, Comparator.comparingDouble(OfflineSpeakerDiarizationSegment::getStart));
        if (offsets == null) {
            int speaker = turns[0].getSpeaker();
            for (OfflineSpeakerDiarizationSegment turn : turns) if (turn.getSpeaker() != speaker) return false;
            lines.put(line(start, text, embedding(turns, speaker)));
            return true;
        }
        Map<Integer, JSArray> embeddings = new HashMap<>();
        int from = 0;
        int speaker = speakerAt(turns, times[0]);
        for (int i = 1; i < times.length; i++) {
            int next = speakerAt(turns, times[i]);
            if (next == speaker) continue;
            if (offsets[i] <= offsets[from]) {
                from = i;
                speaker = next;
                continue;
            }
            if (!isWordBoundary(text, offsets[i])) continue;
            append(lines, text.substring(offsets[from], offsets[i]), start + times[from], turns, embeddings, speaker);
            from = i;
            speaker = next;
        }
        append(lines, text.substring(offsets[from]), start + times[from], turns, embeddings, speaker);
        return true;
    }

    private void append(JSArray lines, String text, double time, OfflineSpeakerDiarizationSegment[] turns,
                        Map<Integer, JSArray> embeddings, int speaker) throws IOException {
        if (text.trim().isEmpty()) return;
        if (speaker >= 0 && !embeddings.containsKey(speaker)) embeddings.put(speaker, embedding(turns, speaker));
        lines.put(line(time, text.trim(), embeddings.get(speaker)));
    }

    private static JSObject line(double time, String text, JSArray embedding) {
        JSObject line = new JSObject().put("time", time).put("text", text);
        if (embedding != null) line.put("speakerEmbedding", embedding);
        return line;
    }

    // Match SentencePiece tokens to offsets in the original text so splitting keeps its spelling and spacing.
    static int[] tokenOffsets(String text, String[] tokens, int timeCount) {
        if (tokens.length != timeCount) return null;
        int[] offsets = new int[tokens.length];
        int cursor = 0;
        for (int i = 0; i < tokens.length; i++) {
            String token = tokens[i].replace('\u2581', ' ').trim();
            if (i != 0) while (cursor < text.length() && Character.isWhitespace(text.charAt(cursor))) cursor++;
            offsets[i] = cursor;
            if (!text.startsWith(token, cursor)) return null;
            cursor += token.length();
        }
        return cursor == text.length() ? offsets : null;
    }

    private static boolean isWordBoundary(String text, int offset) {
        return offset > 0 && offset < text.length() &&
            (!isLatinWord(text.codePointBefore(offset)) || !isLatinWord(text.codePointAt(offset)));
    }

    private static boolean isLatinWord(int codePoint) {
        return Character.isDigit(codePoint) || Character.UnicodeScript.of(codePoint) == Character.UnicodeScript.LATIN;
    }

    private static int speakerAt(OfflineSpeakerDiarizationSegment[] turns, float time) {
        int speaker = -1;
        float distance = .25f;
        for (OfflineSpeakerDiarizationSegment turn : turns) {
            float delta = Math.max(0, Math.max(turn.getStart() - time, time - turn.getEnd()));
            if (delta == 0 && distance == 0 && speaker != turn.getSpeaker()) return -1;
            if (delta < distance) {
                speaker = turn.getSpeaker();
                distance = delta;
            }
        }
        return speaker;
    }

    private int sample(float second) { return Math.max(0, Math.min(length, Math.round(second * RATE))); }

    private JSArray embedding(OfflineSpeakerDiarizationSegment[] turns, int speaker) throws IOException {
        try (FeatureStream voice = new FeatureStream()) {
            for (OfflineSpeakerDiarizationSegment turn : turns) {
                if (turn.getSpeaker() != speaker) continue;
                int first = sample(turn.getStart());
                int last = sample(turn.getEnd());
                for (OfflineSpeakerDiarizationSegment other : turns) {
                    int next = sample(other.getStart());
                    if (next >= last) break;
                    int end = sample(other.getEnd());
                    if (other.getSpeaker() == speaker || end <= first) continue;
                    voice.add(first, next);
                    first = end;
                }
                voice.add(first, last);
            }
            return voice.result();
        }
    }

    private JSArray embedding(int first, int last) throws IOException {
        try (FeatureStream voice = new FeatureStream()) {
            voice.add(first, last);
            return voice.result();
        }
    }

    private final class FeatureStream implements AutoCloseable {
        private static final int MAX_VOICE = 4 * RATE;
        private final OnlineStream stream;
        private int samples;

        FeatureStream() throws IOException { stream = extractor().createStream(); }

        void add(int first, int last) {
            int count = Math.min(last - first, MAX_VOICE - samples);
            if (count <= 0) return;
            stream.acceptWaveform(Arrays.copyOfRange(audio, first, first + count), RATE);
            samples += count;
        }

        JSArray result() {
            if (samples < MIN_VOICE) return null;
            stream.inputFinished();
            if (!extractor.isReady(stream)) return null;
            JSArray embedding = new JSArray();
            for (float value : extractor.compute(stream)) {
                if (!Float.isFinite(value)) return null;
                embedding.put(Float.valueOf(value));
            }
            return embedding;
        }

        @Override public void close() { stream.release(); }
    }

    private SpeakerEmbeddingExtractorConfig embeddingConfig() throws IOException {
        try (java.io.InputStream ignored = assets.open(EMBEDDINGS)) {
            return new SpeakerEmbeddingExtractorConfig(EMBEDDINGS, 1, false, "cpu");
        }
    }

    private SpeakerEmbeddingExtractor extractor() throws IOException {
        if (extractor == null) extractor = new SpeakerEmbeddingExtractor(assets, embeddingConfig());
        return extractor;
    }

    private OfflineSpeakerDiarization diarizer() throws IOException {
        if (diarizer == null) {
            OfflineSpeakerDiarizationConfig config = new OfflineSpeakerDiarizationConfig();
            try (java.io.InputStream ignored = assets.open(SEGMENTATION)) {
                config.getSegmentation().getPyannote().setModel(SEGMENTATION);
            }
            config.getSegmentation().getPyannote().setWindowShiftRatio(.2f);
            config.setEmbedding(embeddingConfig());
            config.getClustering().setThreshold(.5f);
            config.setMinDurationOn(.35f);
            config.setMinDurationOff(.25f);
            diarizer = new OfflineSpeakerDiarization(assets, config);
        }
        return diarizer;
    }

    @Override public void close() {
        if (extractor != null) { extractor.release(); extractor = null; }
        if (diarizer != null) { diarizer.release(); diarizer = null; }
    }
}
