package com.fcjy.fcboard;

import android.app.Service;
import android.content.Intent;
import android.os.IBinder;

public final class LocalSpeechService extends Service {
    private final java.util.Map<String, Session> sessions = new java.util.HashMap<>();
    private final class Session extends ILocalSpeech.Stub {
        final MoonshineSpeech speech = new MoonshineSpeech(LocalSpeechService.this);
        public String inspectWindow() { return VoiceAccessibilityService.inspectWindow(); }
        public boolean accessibilityAction(String command) { return VoiceAccessibilityService.execute(command); }
        public synchronized void prepare() {
            try { speech.prepareModel(); }
            catch (Exception | LinkageError error) { throw new IllegalStateException(error.toString()); }
        }
        public synchronized String start() {
            try { return speech.start().toString(); }
            catch (Exception | LinkageError error) { throw new IllegalStateException(error.toString()); }
        }
        public synchronized String push(String session, byte[] pcm, int sampleRate) {
            return speech.push(session, pcm, sampleRate).toString();
        }
        public synchronized String stop(String session) {
            return speech.stop(session).toString();
        }
        synchronized void close() { speech.release(); }
    }
    @Override public IBinder onBind(Intent intent) {
        Session session = new Session();
        sessions.put(intent.getDataString(), session);
        return session;
    }
    @Override public boolean onUnbind(Intent intent) {
        Session session = sessions.remove(intent.getDataString());
        if (session != null) session.close();
        return false;
    }
}
