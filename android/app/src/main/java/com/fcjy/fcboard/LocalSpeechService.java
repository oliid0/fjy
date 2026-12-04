package com.fcjy.fcboard;

import android.app.Service;
import android.content.Intent;
import android.os.IBinder;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class LocalSpeechService extends Service {
    private final java.util.Map<String, Session> sessions = new java.util.HashMap<>();
    private final BilingualSpeech.Model model = new BilingualSpeech.Model(this);
    private final ExecutorService teardown = Executors.newSingleThreadExecutor();

    private final class Session extends ILocalSpeech.Stub {
        private final BilingualSpeech speech = new BilingualSpeech(model);
        private com.k2fsa.sherpa.onnx.Vad vad;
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
            try { model.prepare(); model.releaseWhenIdle(); }
            catch (Exception | LinkageError error) { throw new IllegalStateException(error.toString()); }
        }
        public synchronized String start() {
            requireOpen();
            try { return speech.start().toString(); }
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
        synchronized void close() {
            closed = true;
            speech.release();
            if (vad != null) { vad.release(); vad = null; }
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
            model.close();
        });
        teardown.shutdown();
        super.onDestroy();
    }
}
