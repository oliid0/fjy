package com.fcjy.fcboard;

import android.app.Service;
import android.content.Intent;
import android.os.IBinder;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.IOException;
import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public final class LocalSpeechService extends Service {
    private final java.util.Map<String, Session> sessions = new java.util.HashMap<>();
    private final ExecutorService teardown = Executors.newSingleThreadExecutor();

    private final class Session extends ILocalSpeech.Stub {
        private final BilingualSpeech speech = new BilingualSpeech(((FcboardApplication)getApplication()).speechModel());
        private com.k2fsa.sherpa.onnx.Vad vad;
        private RecordingAudioDecoder recording;
        private String recordingSession;
        private byte[] recordingPcm;
        private boolean closed;
        public synchronized boolean wakeSpeech(byte[] pcm) {
            requireOpen();
            if (vad == null) {
                com.k2fsa.sherpa.onnx.VadModelConfig config = new com.k2fsa.sherpa.onnx.VadModelConfig();
                config.getSileroVadModelConfig().setModel("speech/vad/silero_vad.onnx");
                config.getSileroVadModelConfig().setMinSpeechDuration(0.032f);
                vad = new com.k2fsa.sherpa.onnx.Vad(getAssets(), config);
            }
            float[] samples = new float[pcm.length / 2];
            for (int i = 0; i < samples.length; i++) {
                samples[i] = ((pcm[2*i] & 255) | (pcm[2*i+1] << 8)) / 32768f;
            }
            vad.acceptWaveform(samples);
            boolean speaking = vad.isSpeechDetected();
            while (!vad.empty()) vad.pop();
            return speaking;
        }
        private void requireOpen() {
            if (closed) throw new IllegalStateException("Speech binding closed");
        }
        public String inspectWindow() { return VoiceAccessibilityService.inspectWindow(); }
        public boolean accessibilityAction(String command) { return VoiceAccessibilityService.execute(command); }
        public synchronized void prepare() {
            requireOpen();
            try { speech.prewarm(); }
            catch (Exception | LinkageError error) { throw new IllegalStateException(error.toString()); }
        }
        public synchronized String start(boolean separateSpeakers) {
            requireOpen();
            try { return speech.start(separateSpeakers).toString(); }
            catch (Exception | LinkageError error) { throw new IllegalStateException(error.toString()); }
        }
        public synchronized String push(String session, byte[] pcm, int sampleRate) {
            requireOpen();
            return speech.push(session, pcm, sampleRate).toString();
        }
        public synchronized String stop(String session) {
            requireOpen();
            return speech.stop(session).toString();
        }

        public synchronized void openRecording(String storedId, String mime, long size, String playbackId) {
            requireOpen();
            if (recording != null) throw new IllegalStateException("Recording transcription is already active");
            try {
                File file = storedId.isEmpty()
                    ? RecordingPackage.playbackTrack(getCacheDir(), playbackId, false)
                    : new RecordingStorage(getNoBackupFilesDir()).open(storedId, mime, size);
                if (file == null) throw new IOException("Recording file is unavailable");
                recording = new RecordingAudioDecoder(file);
                recordingSession = speech.start(true).getString("session");
                recordingPcm = new byte[RecordingAudioDecoder.BLOCK_BYTES];
            } catch (IOException | RuntimeException | LinkageError failure) {
                releaseRecording();
                speech.release();
                throw new IllegalStateException(failure.toString());
            }
        }

        public synchronized String readRecording() {
            requireOpen();
            if (recording == null) throw new IllegalStateException("Recording transcription ended");
            JSArray lines = new JSArray();
            try {
                // Limit each IPC reply independently of the total recording duration.
                for (int i = 0; i < 4; i++) {
                    int length = recording.read(recordingPcm);
                    if (length == 0) {
                        append(lines, speech.stop(recordingSession));
                        releaseRecording();
                        return new JSObject().put("lines", lines).put("done", true).toString();
                    }
                    byte[] block = length == recordingPcm.length ? recordingPcm : Arrays.copyOf(recordingPcm, length);
                    append(lines, speech.push(recordingSession, block, RecordingAudioDecoder.RATE));
                }
                return new JSObject().put("lines", lines).put("done", false).toString();
            } catch (IOException | JSONException | RuntimeException | LinkageError failure) {
                releaseRecording();
                speech.release();
                throw new IllegalStateException(failure.toString());
            }
        }

        private void append(JSArray lines, JSObject result) throws JSONException {
            JSONArray batch = result.getJSONArray("lines");
            for (int i = 0; i < batch.length(); i++) {
                JSONObject line = batch.getJSONObject(i);
                line.put("time", line.getDouble("time") + recording.startSeconds());
                lines.put(line);
            }
        }

        private void releaseRecording() {
            RecordingAudioDecoder previous = recording;
            recording = null;
            recordingSession = null;
            recordingPcm = null;
            if (previous != null) previous.close();
        }

        synchronized void close() {
            closed = true;
            try { releaseRecording(); }
            finally {
                speech.release();
                if (vad != null) { vad.release(); vad = null; }
            }
        }
    }
    @Override public IBinder onBind(Intent intent) {
        Session session = new Session();
        sessions.put(intent.getDataString(), session);
        return session;
    }
    @Override public boolean onUnbind(Intent intent) {
        Session session = sessions.remove(intent.getDataString());
        if (session != null) teardown.execute(session::close);
        return false;
    }
    @Override public void onDestroy() {
        Session[] remaining = sessions.values().toArray(new Session[0]);
        sessions.clear();
        teardown.execute(() -> {
            for (Session session : remaining) session.close();
        });
        teardown.shutdown();
        super.onDestroy();
    }
}
