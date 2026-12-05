package com.fcjy.fcboard;

interface ILocalSpeech {
    String inspectWindow();
    boolean accessibilityAction(String command);
    boolean wakeSpeech(in byte[] pcm);
    void prepare();
    String start(boolean separateSpeakers);
    String push(String session, in byte[] pcm, int sampleRate);
    String stop(String session);
    void openRecording(String storedId, String mime, long size, String playbackId);
    String readRecording();
}
